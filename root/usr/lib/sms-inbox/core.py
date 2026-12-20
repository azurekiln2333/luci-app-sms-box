"""Durable SMS archive and forwarding service. Only the Python standard library is used."""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import shutil
import smtplib
import socket
import sqlite3
import ssl
import subprocess
import tempfile
import threading
import time
import uuid
from datetime import datetime
from email.message import EmailMessage
from email.utils import formatdate, getaddresses
from pathlib import Path

DEFAULTS = {
    "enabled": True, "interval": 5, "data_dir": "/mnt/sda4/sms-inbox",
    "smtp_enabled": False, "smtp_host": "mail.smtp2go.com", "smtp_port": 443,
    "smtp_security": "tls", "smtp_username": "", "smtp_password": "",
    "smtp_from": "", "smtp_to": "", "forward_existing": False,
    "subject_prefix": "[短信]",
}
CONFIG_PATH = "/etc/sms-inbox/config.json"
RUNTIME_DIR = "/var/run/sms-inbox"
MAX_ATTEMPTS = 10
MULTIPART_WINDOW_SECONDS = 60 * 60
SMS_SEND_TIMEOUT = 120
SMS_TEXT_LIMIT = 1000


class InboxError(Exception):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


class PartialDeliveryError(InboxError):
    def __init__(self, recipients):
        self.recipients = list(recipients)
        super().__init__("smtp_recipient_refused", "部分收件邮箱被拒绝，将只重试未成功的收件邮箱")


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def atomic_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor, temporary = tempfile.mkstemp(prefix=".sms-", dir=str(path.parent))
    try:
        os.chmod(temporary, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(_json(data))
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        if os.name == "posix":
            directory = os.open(str(path.parent), os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def read_json(path, default):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        return default
    except (OSError, ValueError) as error:
        raise InboxError("invalid_file", "无法读取配置或状态文件") from error


def _addresses(value):
    if not isinstance(value, str) or re.search(r"[\r\n\x00]", value):
        raise InboxError("invalid_settings", "邮箱地址格式不正确")
    result = [address for _, address in getaddresses([value.replace(";", ",")])]
    if not result or any(not re.fullmatch(r"[^\s<>@,]+@[^\s<>@,]+", a) for a in result):
        raise InboxError("invalid_settings", "请填写有效的邮箱地址")
    return result


def configured(settings):
    return bool(settings.get("smtp_host") and settings.get("smtp_from") and
                settings.get("smtp_to") and
                (not settings.get("smtp_username") or settings.get("smtp_password")))


def redact(error, settings=None):
    # SMTP responses can contain submitted account credentials. Never surface them.
    if isinstance(error, smtplib.SMTPAuthenticationError):
        return "SMTP 身份验证失败，请检查账号与授权码"
    message = str(error)
    if settings:
        for key in ("smtp_password", "smtp_username"):
            secret = settings.get(key)
            if secret:
                message = message.replace(str(secret), "***")
    return message[:500]


class Config:
    def __init__(self, path=None):
        self.path = Path(path or os.environ.get("SMS_INBOX_CONFIG", CONFIG_PATH))

    def load(self):
        stored = read_json(self.path, {})
        if not isinstance(stored, dict):
            raise InboxError("invalid_settings", "配置文件必须是 JSON 对象")
        settings = dict(DEFAULTS)
        settings.update({key: value for key, value in stored.items() if key in DEFAULTS})
        return self.validate(settings)

    @staticmethod
    def validate(settings):
        for key in ("enabled", "smtp_enabled", "forward_existing"):
            if type(settings.get(key)) is not bool:
                raise InboxError("invalid_settings", f"{key} 必须为布尔值")
        for key, lower, upper in (("interval", 3, 300), ("smtp_port", 1, 65535)):
            value = settings.get(key)
            if isinstance(value, str) and value.isdigit():
                value = int(value)
            if type(value) is not int or not lower <= value <= upper:
                raise InboxError("invalid_settings", f"{key} 必须在 {lower}–{upper} 之间")
            settings[key] = value
        for key in ("data_dir", "smtp_host", "smtp_username", "smtp_password", "smtp_from", "smtp_to", "subject_prefix"):
            if not isinstance(settings.get(key), str) or "\x00" in settings[key]:
                raise InboxError("invalid_settings", f"{key} 格式不正确")
            if key != "smtp_password":
                settings[key] = settings[key].strip()
            if re.search(r"[\r\n]", settings[key]):
                raise InboxError("invalid_settings", f"{key} 不能包含换行")
        if not (os.path.isabs(settings["data_dir"]) or settings["data_dir"].startswith("/")) or len(settings["data_dir"]) < 4:
            raise InboxError("invalid_settings", "存储目录必须是绝对路径")
        if settings.get("smtp_security") not in ("tls", "starttls"):
            raise InboxError("invalid_settings", "请选择直接 TLS 或 STARTTLS")
        if not re.fullmatch(r"[A-Za-z0-9_.:-]+", settings["smtp_host"]):
            raise InboxError("invalid_settings", "SMTP 服务器应填写主机名，不要包含网址或路径")
        if len(settings["subject_prefix"]) > 100:
            raise InboxError("invalid_settings", "邮件主题前缀过长")
        for key in ("smtp_from", "smtp_to"):
            if settings[key]:
                addresses = _addresses(settings[key])
                if key == "smtp_from" and len(addresses) != 1:
                    raise InboxError("invalid_settings", "请只填写一个发件邮箱")
        if settings["smtp_enabled"] and not configured(settings):
            raise InboxError("invalid_settings", "启用转发前请填写发件邮箱、收件邮箱和 SMTP 授权信息")
        return settings

    @staticmethod
    def public(settings):
        result = {key: value for key, value in settings.items() if key != "smtp_password"}
        result["smtp_password_set"] = bool(settings.get("smtp_password"))
        return result

    def save(self, changes):
        if not isinstance(changes, dict):
            raise InboxError("invalid_settings", "settings 必须是对象")
        unknown = set(changes) - set(DEFAULTS) - {"clear_password", "smtp_password_set"}
        if unknown:
            raise InboxError("invalid_settings", "配置包含不支持的字段")
        current = self.load()
        for key, value in changes.items():
            if key in DEFAULTS and key != "smtp_password":
                current[key] = value
        if changes.get("clear_password") is True:
            current["smtp_password"] = ""
        elif changes.get("smtp_password"):
            current["smtp_password"] = changes["smtp_password"]
        self.validate(current)
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(self.path.parent, 0o700)
        atomic_json(self.path, current)
        return current


def persistent_storage(data_dir):
    """Reject RAM filesystems and missing /mnt media before creating directories."""
    real = os.path.realpath(data_dir)
    if os.name != "posix":
        raise InboxError("storage_unavailable", "持久化存储检查仅支持路由器 Linux 环境")
    entries = []
    try:
        with open("/proc/mounts", encoding="utf-8") as handle:
            for line in handle:
                fields = line.split()
                if len(fields) >= 4:
                    mount = fields[1].replace("\\040", " ").replace("\\134", "\\")
                    if real == mount or real.startswith(mount.rstrip("/") + "/"):
                        entries.append((len(mount), mount, fields[0], fields[2], fields[3]))
    except OSError as error:
        raise InboxError("storage_unavailable", "无法核验磁盘挂载") from error
    if not entries:
        raise InboxError("storage_unavailable", "短信磁盘尚未挂载")
    _, mount, device, filesystem, options = max(entries)
    if filesystem in ("tmpfs", "ramfs", "devtmpfs", "proc", "sysfs", "squashfs") or "ro" in options.split(","):
        raise InboxError("storage_unavailable", "短信目录必须位于可写的持久化磁盘")
    if real.startswith(("/mnt/", "/media/")) and mount == "/":
        raise InboxError("storage_unavailable", "目标磁盘尚未挂载，已停止写入以保护本地数据")
    return {"mount": mount, "device": device, "filesystem": filesystem}


def normalize_message(modem_id, modem, storage, raw):
    if not isinstance(raw, dict) or not isinstance(raw.get("text"), str):
        raise InboxError("invalid_sms", "模块返回了无效短信记录")
    sender = str(raw.get("sender") or "未知号码")
    timestamp = str(raw.get("timestamp") or "")
    indexes = raw.get("indexes") or ([raw["index"]] if raw.get("index") is not None else [])
    indexes = sorted({int(i) for i in indexes if type(i) is int and i >= 0})
    sim_id = str(modem.get("iccid") or modem.get("imsi") or modem.get("imei") or modem_id)
    context = [modem_id, sim_id, storage, sender, timestamp]
    identity = hashlib.sha256(_json(context + [raw["text"]]).encode()).hexdigest()
    reference = raw.get("concat_ref")
    if reference is None and isinstance(raw.get("udh"), dict):
        reference = raw["udh"].get("ref")
    parts = raw.get("parts") or (raw.get("udh") or {}).get("total") or 1
    return {"id": identity, "identity": identity, "modem": modem_id,
            "device": " ".join(str(modem.get(k) or "") for k in ("manufacturer", "model")).strip() or modem_id,
            "sim_id": sim_id, "storage": storage, "sender": sender,
            "text": raw["text"], "timestamp": timestamp, "indexes": indexes,
            "incomplete": bool(raw.get("incomplete")), "parts": int(parts),
            "multipart_ref": str(reference) if reference is not None else "", "raw": raw}


def multipart_timestamps_match(left, right):
    """Slot numbers and short UDH refs are recycled; constrain fallback merging.

    Compare the SMS service-centre times rather than local import times, so a
    daemon restart or a delayed scan does not split parts of the same message.
    Without parseable, compatible timestamps, retain separate archive records.
    """
    try:
        first = datetime.fromisoformat(left.strip())
        second = datetime.fromisoformat(right.strip())
        return abs((first - second).total_seconds()) <= MULTIPART_WINDOW_SECONDS
    except (AttributeError, TypeError, ValueError):
        return False


class Archive:
    def __init__(self, data_dir, storage_check=persistent_storage, clock=time.time):
        self.directory = Path(data_dir)
        self.path = self.directory / "inbox.sqlite3"
        self.storage_check = storage_check
        self.clock = clock
        self.storage_check(str(self.directory))
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(self.directory, 0o700)
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS messages (
                  id TEXT PRIMARY KEY, identity TEXT UNIQUE NOT NULL,
                  modem TEXT NOT NULL, device TEXT NOT NULL, sim_id TEXT NOT NULL,
                  storage TEXT NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL,
                  timestamp TEXT NOT NULL, received_at REAL NOT NULL, last_seen REAL NOT NULL,
                  read INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0,
                  deleted INTEGER NOT NULL DEFAULT 0, incomplete INTEGER NOT NULL,
                  parts INTEGER NOT NULL, indexes_json TEXT NOT NULL, multipart_ref TEXT NOT NULL,
                  raw_json TEXT NOT NULL, forward_status TEXT NOT NULL,
                  forward_attempts INTEGER NOT NULL DEFAULT 0, forward_error TEXT NOT NULL DEFAULT '',
                  due_at REAL NOT NULL DEFAULT 0, sent_at REAL, lease_until REAL NOT NULL DEFAULT 0,
                  lease_token TEXT NOT NULL DEFAULT ''
                );
                CREATE INDEX IF NOT EXISTS messages_queue ON messages(forward_status,due_at);
                CREATE INDEX IF NOT EXISTS messages_received ON messages(received_at DESC);
                CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS history (
                  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL,
                  sender TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL,
                  error TEXT NOT NULL, at REAL NOT NULL
                );
                PRAGMA user_version=1;
            """)
            # The collector and delivery worker can initialize together.
            # Serialize the read-before-ALTER migration as well as its write.
            db.execute("BEGIN IMMEDIATE")
            columns = {row[1] for row in db.execute("PRAGMA table_info(messages)")}
            if "pending_recipients_json" not in columns:
                db.execute("ALTER TABLE messages ADD COLUMN pending_recipients_json TEXT NOT NULL DEFAULT '[]'")
        os.chmod(self.path, 0o600)

    @contextlib.contextmanager
    def connect(self):
        self.storage_check(str(self.directory))
        db = sqlite3.connect(str(self.path), timeout=10)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA busy_timeout=10000")
        db.execute("PRAGMA synchronous=FULL")
        try:
            with db:
                yield db
        finally:
            db.close()

    @staticmethod
    def _row(row):
        data = dict(row)
        for key in ("read", "starred", "incomplete"):
            data[key] = bool(data[key])
        data["indexes"] = json.loads(data.pop("indexes_json"))
        data["pending_recipients"] = json.loads(data.pop("pending_recipients_json", "[]"))
        for key in ("identity", "raw_json", "sim_id", "deleted", "lease_token", "lease_until"):
            data.pop(key, None)
        return data

    def import_store(self, modem_id, modem, storage, messages, settings):
        if not isinstance(messages, list):
            raise InboxError("invalid_sms", "模块没有返回短信列表")
        normalized = [normalize_message(modem_id, modem, storage, raw) for raw in messages]
        sim = str(modem.get("iccid") or modem.get("imsi") or modem.get("imei") or modem_id)
        seed_key = "seed:" + _json([modem_id, sim, storage])
        now = self.clock()
        inserted = 0
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            seeded = db.execute("SELECT 1 FROM meta WHERE key=?", (seed_key,)).fetchone() is not None
            for message in normalized:
                old = db.execute("SELECT * FROM messages WHERE identity=?", (message["identity"],)).fetchone()
                if old is None and message["multipart_ref"] and message["indexes"]:
                    candidates = db.execute(
                        "SELECT * FROM messages WHERE modem=? AND sim_id=? AND storage=? AND sender=? AND multipart_ref=? AND parts=?",
                        (modem_id, sim, storage, message["sender"], message["multipart_ref"], message["parts"])).fetchall()
                    for candidate in candidates:
                        overlap = set(json.loads(candidate["indexes_json"])) & set(message["indexes"])
                        same_time = multipart_timestamps_match(candidate["timestamp"], message["timestamp"])
                        if overlap and same_time and (candidate["incomplete"] or message["incomplete"]):
                            old = candidate
                            break
                should_forward = settings["smtp_enabled"] and (seeded or settings["forward_existing"])
                state = "partial" if message["incomplete"] else ("pending" if should_forward else "historical" if not seeded else "disabled")
                if old is not None:
                    # A temporarily missing segment must never erase an already complete archive.
                    if message["incomplete"] and not old["incomplete"]:
                        db.execute("UPDATE messages SET last_seen=? WHERE id=?", (now, old["id"]))
                        continue
                    changed_state = old["forward_status"]
                    if old["incomplete"] and not message["incomplete"]:
                        changed_state = state
                    db.execute("""UPDATE messages SET identity=?,device=?,text=?,timestamp=?,last_seen=?,
                        incomplete=?,parts=?,indexes_json=?,raw_json=?,forward_status=? WHERE id=?""",
                        (message["identity"], message["device"], message["text"], message["timestamp"], now,
                         int(message["incomplete"]), message["parts"], _json(message["indexes"]), _json(message["raw"]), changed_state, old["id"]))
                else:
                    db.execute("""INSERT INTO messages
                        (id,identity,modem,device,sim_id,storage,sender,text,timestamp,received_at,last_seen,
                        incomplete,parts,indexes_json,multipart_ref,raw_json,forward_status,due_at)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                        (message["id"], message["identity"], modem_id, message["device"], sim, storage,
                         message["sender"], message["text"], message["timestamp"], now, now,
                         int(message["incomplete"]), message["parts"], _json(message["indexes"]),
                         message["multipart_ref"], _json(message["raw"]), state, now))
                    inserted += 1
            db.execute("INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)", (seed_key, str(now)))
        return inserted

    def messages(self, query="", store="", modem="", filter="all", limit=50, offset=0):
        if store not in ("", "SM", "ME") or filter not in ("", "all", "unread", "starred"):
            raise InboxError("invalid_filter", "短信筛选条件无效")
        try:
            limit = max(1, min(int(limit), 200))
            offset = max(0, int(offset))
        except (ValueError, TypeError) as error:
            raise InboxError("invalid_filter", "分页参数无效") from error
        where, values = ["deleted=0"], []
        if query:
            if not isinstance(query, str):
                raise InboxError("invalid_filter", "搜索词必须是文本")
            where.append("(instr(lower(sender),lower(?))>0 OR instr(lower(text),lower(?))>0)")
            values += [query[:1000], query[:1000]]
        if store:
            where.append("storage=?")
            values.append(store)
        if modem:
            where.append("modem=?")
            values.append(modem)
        if filter == "unread":
            where.append("read=0")
        elif filter == "starred":
            where.append("starred=1")
        condition = " AND ".join(where)
        with self.connect() as db:
            total = db.execute("SELECT count(*) FROM messages WHERE " + condition, values).fetchone()[0]
            rows = db.execute("SELECT * FROM messages WHERE " + condition +
                              " ORDER BY timestamp DESC,received_at DESC,id DESC LIMIT ? OFFSET ?",
                              values + [limit, offset]).fetchall()
        return {"ok": True, "messages": [self._row(row) for row in rows], "total": total}

    def update(self, id, **changes):
        entries, values = [], []
        for key in ("read", "starred"):
            if key in changes:
                if type(changes[key]) is not bool:
                    raise InboxError("invalid_update", "短信状态必须是布尔值")
                entries.append(key + "=?")
                values.append(int(changes[key]))
        if not entries:
            raise InboxError("invalid_update", "没有需要更新的状态")
        with self.connect() as db:
            result = db.execute("UPDATE messages SET " + ",".join(entries) + " WHERE id=? AND deleted=0", values + [id])
            if not result.rowcount:
                raise InboxError("not_found", "短信不存在")
        return {"ok": True}

    def remove(self, id):
        with self.connect() as db:
            result = db.execute("UPDATE messages SET deleted=1 WHERE id=? AND deleted=0", (id,))
            if not result.rowcount:
                raise InboxError("not_found", "短信不存在")
        return {"ok": True}

    def retry(self, id):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM messages WHERE id=? AND deleted=0", (id,)).fetchone()
            if row is None:
                raise InboxError("not_found", "短信不存在")
            if row["incomplete"]:
                raise InboxError("incomplete_sms", "长短信尚未接收完整，暂不转发")
            if row["forward_status"] == "sending" and row["lease_until"] > self.clock():
                raise InboxError("delivery_busy", "该短信正在转发")
            db.execute("UPDATE messages SET forward_status='pending',forward_attempts=0,forward_error='',due_at=?,lease_until=0,lease_token='',pending_recipients_json='[]' WHERE id=?", (self.clock(), id))
        return {"ok": True}

    def enqueue_history(self):
        with self.connect() as db:
            db.execute("UPDATE messages SET forward_status='pending',due_at=? WHERE deleted=0 AND incomplete=0 AND forward_status IN ('historical','disabled')", (self.clock(),))

    def claim_delivery(self):
        now = self.clock()
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("""SELECT * FROM messages WHERE deleted=0 AND incomplete=0 AND
                ((forward_status IN ('pending','failed') AND due_at<=? AND forward_attempts<?)
                 OR (forward_status='sending' AND lease_until<?)) ORDER BY due_at,received_at LIMIT 1""", (now, MAX_ATTEMPTS, now)).fetchone()
            if row is None:
                return None
            token = uuid.uuid4().hex
            db.execute("UPDATE messages SET forward_status='sending',forward_attempts=forward_attempts+1,lease_until=?,lease_token=? WHERE id=?", (now + 180, token, row["id"]))
            message = self._row(row)
            message["forward_attempts"] += 1
            message["lease_token"] = token
            return message

    def finish_delivery(self, message, error="", failed_recipients=None):
        now = self.clock()
        status = "failed" if error else "sent"
        backoff = min(3600, 15 * 2 ** min(message["forward_attempts"] - 1, 8))
        remaining = (failed_recipients if failed_recipients is not None else message.get("pending_recipients", [])) if error else []
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            result = db.execute("""UPDATE messages SET forward_status=?,forward_error=?,due_at=?,sent_at=?,lease_until=0,lease_token='',pending_recipients_json=?
                 WHERE id=? AND lease_token=? AND forward_status='sending'""",
                 (status, error[:500], now + backoff if error else 0, None if error else now, _json(remaining), message["id"], message["lease_token"]))
            if result.rowcount:
                db.execute("INSERT INTO history(id,sender,status,attempts,error,at) VALUES (?,?,?,?,?,?)", (message["id"], message["sender"], status, message["forward_attempts"], error[:500], now))
                db.execute("INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)", ("smtp_last_error" if error else "smtp_last_success", error[:500] if error else str(now)))
                if not error:
                    db.execute("INSERT OR REPLACE INTO meta(key,value) VALUES ('smtp_last_error','')")

    def overview(self):
        with self.connect() as db:
            values = db.execute("""SELECT count(*) total,COALESCE(sum(read=0),0) unread,
                COALESCE(sum(starred=1),0) starred,COALESCE(sum(forward_status='sent'),0) forwarded,
                COALESCE(sum(forward_status IN ('pending','sending')),0) pending,
                COALESCE(sum(forward_status='failed'),0) failed FROM messages WHERE deleted=0""").fetchone()
            history = [dict(row) for row in db.execute("SELECT id,sender,status,attempts,error,at FROM history ORDER BY seq DESC LIMIT 20")]
            meta = dict(db.execute("SELECT key,value FROM meta WHERE key LIKE 'smtp_%'"))
        return {"counts": dict(values), "history": history,
                "smtp": {"last_success": float(meta.get("smtp_last_success") or 0), "last_error": meta.get("smtp_last_error", "")}}


class ModemClient:
    def call(self, method, arguments=None, timeout=8):
        command = ["ubus", "-t", str(timeout), "call", "wwand", method, _json(arguments or {})]
        try:
            result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout + 3, check=False)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise InboxError("modem_unavailable", "Modem Tools 服务不可用或读取超时") from error
        if result.returncode:
            raise InboxError("modem_unavailable", "Modem Tools 调用失败，请检查模块连接及 wwand 服务")
        try:
            data = json.loads(result.stdout)
        except ValueError as error:
            raise InboxError("invalid_modem_reply", "Modem Tools 返回无效数据") from error
        if not isinstance(data, dict) or data.get("ok") is False or data.get("error"):
            detail = str(data.get("error", "unknown")) if isinstance(data, dict) else "invalid reply"
            raise InboxError("modem_error", "模块短信读取失败：" + detail[:100])
        return data

    def modems(self):
        result = self.call("status").get("modems")
        if not isinstance(result, dict):
            raise InboxError("invalid_modem_reply", "未发现可读取的模块列表")
        return result

    @staticmethod
    def ready(modem):
        if not isinstance(modem, dict) or modem.get("state") in ("ABSENT", "INIT_TRANSPORT", "FAILED", "STOPPED"):
            return False
        return bool(modem.get("at_tty") or (modem.get("protocol") in ("qmi", "mbim") and modem.get("device")))

    def messages(self, modem_id, storage):
        # Recheck immediately before every store. Never call the buggy absent-AT path.
        modem = self.modems().get(modem_id, {})
        if not self.ready(modem):
            raise InboxError("modem_offline", "模块控制通道尚未就绪，等待自动重试")
        data = self.call("modem_sms_list", {"modem": modem_id, "storage": storage}, timeout=30)
        if not isinstance(data.get("messages"), list):
            raise InboxError("invalid_modem_reply", "模块未返回有效短信列表")
        return modem, data["messages"]

    def choices(self):
        choices = []
        for modem_id, modem in self.modems().items():
            if not isinstance(modem_id, str) or not modem_id or not isinstance(modem, dict):
                continue
            label = " ".join(value.strip() for key in ("manufacturer", "model")
                             if isinstance(value := modem.get(key), str) and value.strip())
            choices.append({"id": modem_id, "label": label or modem_id, "ready": self.ready(modem)})
        return choices

    @staticmethod
    def send_failure(data=None, uncertain=False):
        result = {"ok": False, "error": "sms_send_unknown" if uncertain else "sms_send_failed",
                  "message": ("发送结果无法确认，请先核实，避免重复发送" if uncertain else
                              "模块未能完成短信发送，请检查 SIM 卡和蜂窝网络状态")}
        if isinstance(data, dict) and type(data.get("sent")) is int and data["sent"] >= 0:
            result["sent"] = data["sent"]
        if uncertain:
            result["uncertain"] = True
        return result

    def send_sms(self, modem_id, number, text):
        if not isinstance(modem_id, str) or not modem_id.strip():
            raise InboxError("invalid_arguments", "请选择发送短信的模块")
        if not isinstance(number, str) or not re.fullmatch(r"\+?[0-9]{1,20}", number):
            raise InboxError("invalid_arguments", "收件号码必须为 1–20 位数字，可在开头添加 +")
        if not isinstance(text, str) or not text.strip() or len(text) > SMS_TEXT_LIMIT:
            raise InboxError("invalid_arguments", "短信内容不能为空，且不能超过 1000 个字符")
        if "\x00" in text:
            raise InboxError("invalid_arguments", "短信内容不能包含 NUL 字符")
        try:
            text.encode("utf-8")
        except UnicodeEncodeError as error:
            raise InboxError("invalid_arguments", "短信内容必须是有效的 Unicode 文本") from error
        # A selected module can disappear after the compose page loaded.
        # Recheck live status without consulting the inbox disk or SMTP config.
        modems = self.modems()
        if modem_id not in modems:
            raise InboxError("invalid_modem", "所选模块已不可用，请刷新模块列表")
        if not self.ready(modems[modem_id]):
            raise InboxError("modem_offline", "模块控制通道尚未就绪，请检查模块连接")
        command = ["ubus", "-t", str(SMS_SEND_TIMEOUT), "call", "wwand", "modem_sms_send",
                   _json({"modem": modem_id, "number": number, "text": text})]
        # Keep this separate from call(): its read-error conversion would discard
        # confirmed partial sends, and a send must never be retried automatically.
        try:
            result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8",
                                    errors="replace", timeout=SMS_SEND_TIMEOUT + 3, check=False)
        except (OSError, subprocess.TimeoutExpired):
            return self.send_failure(uncertain=True)
        try:
            data = json.loads(result.stdout)
        except ValueError:
            return self.send_failure(uncertain=True)
        if result.returncode or not isinstance(data, dict):
            return self.send_failure(data, uncertain=True)
        if data.get("ok") is False or data.get("error"):
            if data.get("ok") is not False or not isinstance(data.get("error"), str) or not data["error"]:
                return self.send_failure(data, uncertain=True)
            # AT/QMI wrap their transport error in detail. A reported timeout
            # still leaves the current segment unknown, even with earlier sent parts.
            cause = data.get("detail")
            if isinstance(cause, dict):
                cause = cause.get("error") or cause.get("code")
            timed_out = isinstance(cause, str) and re.search(r"\b(?:timeout|timed out|ETIMEDOUT)\b", cause, re.I)
            return self.send_failure(data, uncertain=bool(timed_out) or data.get("error") == "timeout" or
                                     data.get("uncertain") is True)
        parts, refs = data.get("parts"), data.get("refs")
        if (data.get("ok") is not True or type(parts) is not int or parts <= 0 or
                not isinstance(refs, list) or
                any(ref is not None and (type(ref) is not int or ref < 0) for ref in refs)):
            return self.send_failure(data, uncertain=True)
        return {"ok": True, "parts": parts, "refs": refs,
                "message": "模块已接受短信分段，不代表收件人已收到"}


class SMTPDelivery:
    def __init__(self, ssl_factory=None, starttls_factory=None, context_factory=ssl.create_default_context):
        self.ssl_factory = ssl_factory or smtplib.SMTP_SSL
        self.starttls_factory = starttls_factory or smtplib.SMTP
        self.context_factory = context_factory

    def send(self, settings, message=None):
        if not configured(settings):
            raise InboxError("smtp_not_configured", "请先保存完整的 SMTP 服务器和邮箱信息")
        mail = EmailMessage()
        sender = _addresses(settings["smtp_from"])[0]
        recipients = (message.get("pending_recipients") if message else None) or _addresses(settings["smtp_to"])
        mail["From"] = settings["smtp_from"]
        mail["To"] = ", ".join(recipients)
        mail["Date"] = formatdate(localtime=True)
        if message:
            mail["Subject"] = f'{settings["subject_prefix"]} {message["sender"]}'
            mail["Message-ID"] = f'<sms-{message["id"]}@luci-sms.local>'
            mail["X-SMS-Archive-ID"] = message["id"]
            body = f'来自：{message["sender"]}\n时间：{message["timestamp"]}\n模块：{message["device"]}\n存储：{message["storage"]}\n\n{message["text"]}\n'
        else:
            mail["Subject"] = settings["subject_prefix"] + " 邮件转发测试"
            body = "这是一封来自路由器短信箱的测试邮件。\n收到此邮件说明 SMTP 服务器、TLS 和邮箱配置已成功连通。\n"
        mail.set_content(body, charset="utf-8")
        context = self.context_factory()
        if settings["smtp_security"] == "tls":
            client = self.ssl_factory(settings["smtp_host"], settings["smtp_port"], timeout=20, context=context)
        else:
            client = self.starttls_factory(settings["smtp_host"], settings["smtp_port"], timeout=20)
        try:
            client.ehlo()
            if settings["smtp_security"] == "starttls":
                client.starttls(context=context)
                client.ehlo()
            if settings["smtp_username"]:
                client.login(settings["smtp_username"], settings["smtp_password"])
            refused = client.send_message(mail, from_addr=sender, to_addrs=recipients)
            if refused:
                raise PartialDeliveryError(refused)
        finally:
            # A failed QUIT after accepted DATA must not turn an acknowledged delivery into a retry.
            try:
                client.quit()
            except (OSError, smtplib.SMTPException):
                client.close()


class Application:
    def __init__(self, config=None, runtime_dir=None, storage_check=persistent_storage,
                 modem=None, delivery=None, clock=time.time):
        self.config = config or Config()
        self.runtime = Path(runtime_dir or os.environ.get("SMS_INBOX_RUNTIME", RUNTIME_DIR))
        self.storage_check = storage_check
        self.modem = modem or ModemClient()
        self.delivery = delivery or SMTPDelivery()
        self.clock = clock
        self._heartbeat_lock = threading.RLock()
        self._stopped = False

    def archive(self, settings=None):
        settings = settings or self.config.load()
        return Archive(settings["data_dir"], self.storage_check, self.clock)

    def heartbeat(self, **updates):
        # Collection and SMTP run independently but share one status snapshot.
        # Atomic rename alone cannot prevent two read/merge/write operations
        # from losing each other's fields.
        with self._heartbeat_lock:
            state = read_json(self.runtime / "status.json", {})
            if self._stopped:
                return state
            state.update(updates)
            state.update({"pid": os.getpid(), "heartbeat": self.clock(), "stopped": False})
            atomic_json(self.runtime / "status.json", state)
            return state

    def mark_stopped(self):
        with self._heartbeat_lock:
            self._stopped = True
            state = read_json(self.runtime / "status.json", {})
            state.update({"pid": 0, "heartbeat": self.clock(), "stopped": True})
            atomic_json(self.runtime / "status.json", state)

    def collect_once(self):
        settings = self.config.load()
        self.heartbeat(last_error="", poll_interval=settings["interval"])
        if not settings["enabled"]:
            self.heartbeat(last_error="短信采集已暂停")
            return {"ok": True, "inserted": 0}
        archive = self.archive(settings)
        modems = self.modem.modems()
        snapshots, errors, inserted = [], [], 0
        for modem_id, modem in modems.items():
            snapshot = {"id": modem_id, "label": " ".join(str(modem.get(k) or "") for k in ("manufacturer", "model")).strip() or modem_id,
                        "state": str(modem.get("state") or "UNKNOWN"), "stores": {}}
            for storage in ("SM", "ME"):
                self.heartbeat(modems=snapshots + [snapshot])
                try:
                    current, messages = self.modem.messages(modem_id, storage)
                    inserted += archive.import_store(modem_id, current, storage, messages, settings)
                    snapshot["stores"][storage] = {"count": len(messages), "error": "", "last_sync": self.clock()}
                except (InboxError, OSError, sqlite3.Error) as error:
                    detail = redact(error, settings)
                    snapshot["stores"][storage] = {"count": None, "error": detail}
                    errors.append(detail)
            snapshots.append(snapshot)
        if not modems:
            errors.append("未发现蜂窝模块，等待连接")
        self.heartbeat(last_scan=self.clock(), last_error="；".join(dict.fromkeys(errors)), modems=snapshots)
        return {"ok": not errors, "inserted": inserted}

    def deliver_once(self, batch=5):
        settings = self.config.load()
        if not settings["enabled"] or not settings["smtp_enabled"]:
            return 0
        archive = self.archive(settings)
        if settings["forward_existing"]:
            archive.enqueue_history()
        delivered = 0
        for _ in range(batch):
            message = archive.claim_delivery()
            if message is None:
                break
            self.heartbeat()
            try:
                self.delivery.send(settings, message)
            except PartialDeliveryError as error:
                archive.finish_delivery(message, redact(error, settings), error.recipients)
            except (InboxError, OSError, smtplib.SMTPException, ValueError) as error:
                archive.finish_delivery(message, redact(error, settings))
            else:
                archive.finish_delivery(message)
                delivered += 1
        return delivered

    def status(self):
        settings = self.config.load()
        state = read_json(self.runtime / "status.json", {})
        running = False
        if state.get("pid") and self.clock() - state.get("heartbeat", 0) < max(120, settings["interval"] * 4):
            try:
                pid = int(state["pid"])
                if os.name == "posix":
                    os.kill(pid, 0)
                    running = True
                else:
                    # Windows does not implement POSIX kill(pid, 0) safely.
                    running = pid == os.getpid()
            except (OSError, ValueError):
                pass
        result = {"ok": True,
                  "service": {"running": running, "last_scan": state.get("last_scan", 0), "last_error": state.get("last_error", ""), "poll_interval": settings["interval"]},
                  "storage": {"path": str(Path(settings["data_dir"]) / "inbox.sqlite3"), "available": False, "free_bytes": 0, "db_bytes": 0},
                  "counts": {"total": 0, "unread": 0, "starred": 0, "forwarded": 0, "pending": 0, "failed": 0},
                  "modems": state.get("modems", []),
                  "smtp": {"enabled": settings["smtp_enabled"], "configured": configured(settings), "last_success": 0, "last_error": state.get("delivery_error", "")}, "history": []}
        try:
            archive = self.archive(settings)
            overview = archive.overview()
            result["counts"] = overview["counts"]
            result["history"] = overview["history"]
            result["smtp"].update(overview["smtp"])
            if state.get("delivery_error"):
                result["smtp"]["last_error"] = state["delivery_error"]
            result["storage"].update({"available": True, "free_bytes": shutil.disk_usage(settings["data_dir"]).free, "db_bytes": archive.path.stat().st_size})
        except (InboxError, OSError, sqlite3.Error) as error:
            result["storage"]["error"] = redact(error, settings)
            result["service"]["last_error"] = redact(error, settings)
        return result

    def dispatch(self, method, arguments=None):
        arguments = arguments or {}
        if not isinstance(arguments, dict):
            raise InboxError("invalid_arguments", "参数必须是 JSON 对象")
        if method == "status":
            return self.status()
        if method == "modems":
            return {"ok": True, "modems": self.modem.choices()}
        if method == "send_sms":
            return self.modem.send_sms(arguments.get("modem"), arguments.get("number"), arguments.get("text"))
        if method == "get_settings":
            return {"ok": True, "settings": Config.public(self.config.load())}
        if method == "save_settings":
            old = self.config.load()
            updated = self.config.save(arguments.get("settings"))
            self.runtime.mkdir(parents=True, exist_ok=True, mode=0o700)
            atomic_json(self.runtime / "sync.request", {"at": self.clock()})
            # The daemon enqueues history after the disk is available. A saved
            # configuration must not be reported as failed because media is absent.
            return {"ok": True, "settings": Config.public(updated), "restart_required": old["data_dir"] != updated["data_dir"]}
        if method == "sync":
            atomic_json(self.runtime / "sync.request", {"at": self.clock()})
            return {"ok": True, "message": "已请求同步"}
        if method == "test_smtp":
            settings = self.config.load()
            try:
                self.delivery.send(settings)
            except (InboxError, OSError, smtplib.SMTPException, ValueError) as error:
                raise InboxError("smtp_failed", redact(error, settings)) from error
            return {"ok": True, "message": "SMTP 服务器已接收测试邮件"}
        archive = self.archive()
        if method == "messages":
            return archive.messages(**{key: arguments[key] for key in ("query", "store", "modem", "filter", "limit", "offset") if key in arguments})
        if method in ("update", "remove", "retry"):
            message_id = arguments.get("id")
            if not isinstance(message_id, str) or not re.fullmatch(r"[a-f0-9]{64}", message_id):
                raise InboxError("invalid_id", "短信标识无效")
            if method == "update":
                return archive.update(message_id, **{key: arguments[key] for key in ("read", "starred") if key in arguments})
            return getattr(archive, method)(message_id)
        raise InboxError("unknown_method", "未知操作")
