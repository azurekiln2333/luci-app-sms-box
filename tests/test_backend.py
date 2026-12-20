"""Behavior checks for durable archive, settings, modem guards and SMTP forwarding."""
import copy
import importlib.util
import json
import os
import smtplib
import socketserver
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from email import policy
from email.parser import BytesParser
from pathlib import Path
from unittest.mock import Mock, patch

BACKEND = Path(__file__).resolve().parents[1] / "root/usr/lib/sms-inbox"
sys.path.insert(0, str(BACKEND))
import core
from daemon import DaemonRunner
from core import (Application, Archive, Config, DEFAULTS, InboxError, ModemClient, PartialDeliveryError,
                  SMTPDelivery, atomic_json, persistent_storage)


MODEM = {"iccid": "test-sim", "manufacturer": "Quectel", "model": "EC200U",
         "state": "REGISTERING", "at_tty": "/dev/ttyUSB0"}


def sms(text="验证码 123456", **extra):
    result = {"sender": "10001", "timestamp": "2026-10-24 19:00:00 +08:00",
              "text": text, "index": 3, "storage": "ME"}
    result.update(extra)
    return result


def allow_storage(_path):
    return {"mount": "/test", "filesystem": "test"}


class BackendCase(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.time = 1000.0
        self.settings = copy.deepcopy(DEFAULTS)
        self.settings["data_dir"] = str(self.root / "archive")
        self.config = Config(self.root / "private/config.json")
        self.config.save(self.settings)
        self.archive = Archive(self.settings["data_dir"], allow_storage, lambda: self.time)

    def tearDown(self):
        self.temporary.cleanup()

    def import_sms(self, records, settings=None, storage="ME", modem=None):
        return self.archive.import_store("modem0", modem or MODEM, storage, records, settings or self.settings)

    def test_repeated_scan_and_restart_preserve_state_and_deleted_tombstone(self):
        self.assertEqual(self.import_sms([sms()]), 1)
        identifier = self.archive.messages()["messages"][0]["id"]
        self.archive.update(identifier, read=True, starred=True)
        self.assertEqual(self.import_sms([sms(index=8)]), 0)
        restarted = Archive(self.settings["data_dir"], allow_storage)
        row = restarted.messages()["messages"][0]
        self.assertEqual(row["indexes"], [8])
        self.assertTrue(row["read"])
        self.assertTrue(row["starred"])
        restarted.remove(identifier)
        self.import_sms([sms(index=11)])
        self.assertEqual(restarted.messages()["total"], 0)
        db = sqlite3.connect(restarted.path)
        try:
            self.assertEqual(db.execute("SELECT count(*) FROM messages").fetchone()[0], 1)
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        finally:
            db.close()

    def test_new_sim_and_store_are_distinct_sources(self):
        self.import_sms([sms()])
        self.import_sms([sms()], storage="SM")
        other = dict(MODEM, iccid="another-sim")
        self.import_sms([sms()], modem=other)
        self.assertEqual(self.archive.messages()["total"], 3)

    def test_initial_history_not_forwarded_but_new_messages_are(self):
        self.settings["smtp_enabled"] = True
        self.import_sms([sms()])
        self.assertIsNone(self.archive.claim_delivery())
        self.time += 5
        self.import_sms([sms(), sms("新短信", index=4, timestamp="2026-10-24 19:01:00 +08:00")])
        message = self.archive.claim_delivery()
        self.assertEqual(message["text"], "新短信")
        self.archive.finish_delivery(message)
        self.assertIsNone(self.archive.claim_delivery())
        self.import_sms([sms(), sms("新短信", index=4, timestamp="2026-10-24 19:01:00 +08:00")])
        self.assertEqual(self.archive.overview()["counts"]["forwarded"], 1)
        self.assertIsNone(self.archive.claim_delivery())

    def test_incomplete_multipart_updates_without_losing_read_state(self):
        self.import_sms([])
        self.settings["smtp_enabled"] = True
        partial = sms("第一段", concat_ref=12, parts=2, indexes=[5], incomplete=True)
        self.import_sms([partial])
        identifier = self.archive.messages()["messages"][0]["id"]
        self.archive.update(identifier, starred=True)
        self.assertIsNone(self.archive.claim_delivery())
        complete = sms("第一段第二段", concat_ref=12, parts=2, indexes=[5, 6], incomplete=False)
        self.assertEqual(self.import_sms([complete]), 0)
        self.assertEqual(self.archive.messages()["total"], 1)
        row = self.archive.messages()["messages"][0]
        self.assertEqual(row["id"], identifier)
        self.assertEqual(row["text"], "第一段第二段")
        self.assertTrue(row["starred"])
        self.import_sms([partial])
        self.assertEqual(self.archive.messages()["messages"][0]["text"], "第一段第二段")
        self.assertIsNotNone(self.archive.claim_delivery())

    def test_multipart_recycled_reference_and_slot_on_new_date_stay_distinct(self):
        old_partial = sms("旧短信第一段", concat_ref=12, parts=2, indexes=[5], incomplete=True,
                          timestamp="2026-10-24 19:00:00 +08:00")
        self.import_sms([old_partial])
        old_id = self.archive.messages()["messages"][0]["id"]
        new_complete = sms("新短信第一段第二段", concat_ref=12, parts=2, indexes=[5, 6], incomplete=False,
                           timestamp="2026-10-25 19:00:00 +08:00")
        self.assertEqual(self.import_sms([new_complete]), 1)
        rows = self.archive.messages()["messages"]
        self.assertEqual(len(rows), 2)
        old = next(row for row in rows if row["id"] == old_id)
        self.assertEqual(old["text"], "旧短信第一段")
        self.assertTrue(old["incomplete"])

        # A later partial must not be discarded against an old complete record.
        third_partial = sms("第三条短信第一段", concat_ref=12, parts=2, indexes=[5], incomplete=True,
                            timestamp="2026-10-26 19:00:00 +08:00")
        self.assertEqual(self.import_sms([third_partial]), 1)
        self.assertEqual(self.archive.messages()["total"], 3)
        third_complete = sms("第三条短信第一段第二段", concat_ref=12, parts=2, indexes=[5, 6], incomplete=False,
                             timestamp="2026-10-26 19:00:02 +08:00")
        self.assertEqual(self.import_sms([third_complete]), 0)
        rows = self.archive.messages()["messages"]
        self.assertEqual(len(rows), 3)
        self.assertIn("新短信第一段第二段", [row["text"] for row in rows])
        self.assertIn("第三条短信第一段第二段", [row["text"] for row in rows])

    def test_multipart_timestamp_window_uses_sms_time_and_handles_offsets(self):
        partial = sms("后半段", concat_ref=20, parts=2, indexes=[8], incomplete=True,
                      timestamp="2026-10-25 00:01:00 +08:00")
        self.import_sms([partial])
        identifier = self.archive.messages()["messages"][0]["id"]
        self.time += 3 * 24 * 3600  # Late scan, but the original SMS times agree.
        complete = sms("前半段后半段", concat_ref=20, parts=2, indexes=[7, 8], incomplete=False,
                       timestamp="2026-10-24 16:00:00 +00:00")
        self.assertEqual(self.import_sms([complete]), 0)
        self.assertEqual(self.archive.messages()["total"], 1)
        self.assertEqual(self.archive.messages()["messages"][0]["id"], identifier)
        self.assertFalse(self.archive.messages()["messages"][0]["incomplete"])

    def test_multipart_without_parseable_timestamp_is_not_merged_by_slot(self):
        partial = sms("未知时间第一段", concat_ref=30, parts=2, indexes=[9], incomplete=True, timestamp="")
        self.import_sms([partial])
        complete = sms("未知时间另一条短信", concat_ref=30, parts=2, indexes=[9, 10], incomplete=False, timestamp="")
        self.assertEqual(self.import_sms([complete]), 1)
        self.assertEqual(self.archive.messages()["total"], 2)

    def test_queue_claim_retry_and_restart_are_durable(self):
        self.import_sms([sms()])
        identifier = self.archive.messages()["messages"][0]["id"]
        self.archive.retry(identifier)
        claim = self.archive.claim_delivery()
        self.assertIsNotNone(claim)
        other = Archive(self.settings["data_dir"], allow_storage, lambda: self.time)
        self.assertIsNone(other.claim_delivery())
        self.archive.finish_delivery(claim, "temporary failure")
        self.assertIsNone(other.claim_delivery())
        self.time += 20
        again = other.claim_delivery()
        self.assertEqual(again["forward_attempts"], 2)
        other.finish_delivery(again)
        self.assertIsNone(self.archive.claim_delivery())
        self.assertEqual(other.overview()["history"][0]["status"], "sent")

    def test_search_filter_and_rejected_update(self):
        self.import_sms([sms("One 中文"), sms("Two", index=9, sender="service", timestamp="later")])
        identifier = self.archive.messages(query="中文")["messages"][0]["id"]
        self.archive.update(identifier, read=True, starred=True)
        self.assertEqual(self.archive.messages(filter="starred")["total"], 1)
        self.assertEqual(self.archive.messages(filter="unread")["total"], 1)
        self.assertEqual(self.archive.messages(query="SERVICE")["total"], 1)
        with self.assertRaises(InboxError):
            self.archive.update(identifier, read="false")
        with self.assertRaises(InboxError):
            self.archive.messages(store="invalid")

    def test_password_is_preserved_masked_and_validation_rejects_header_injection(self):
        self.config.save({"smtp_password": "secret-token", "smtp_username": "account"})
        self.config.save({"smtp_password": "", "smtp_port": "443"})
        self.assertEqual(self.config.load()["smtp_password"], "secret-token")
        app = Application(self.config, self.root / "run", allow_storage)
        public = app.dispatch("get_settings")["settings"]
        self.assertNotIn("smtp_password", public)
        self.assertTrue(public["smtp_password_set"])
        self.assertEqual(public["smtp_security"], "tls")
        self.assertEqual(public["smtp_host"], "mail.smtp2go.com")
        with self.assertRaises(InboxError):
            self.config.save({"smtp_from": "good@example.com\r\nBcc: bad@example.com"})
        self.assertEqual(self.config.load()["smtp_from"], "")
        self.config.save({"clear_password": True})
        self.assertEqual(self.config.load()["smtp_password"], "")

    def test_unavailable_storage_does_not_create_archive(self):
        absent = self.root / "absent"

        def fail(_path):
            raise InboxError("storage_unavailable", "disk missing")

        with self.assertRaises(InboxError):
            Archive(str(absent), fail)
        self.assertFalse(absent.exists())
        app = Application(self.config, self.root / "run", fail)
        status = app.status()
        self.assertFalse(status["storage"]["available"])
        self.assertIn("disk missing", status["service"]["last_error"])
        self.assertEqual(app.dispatch("get_settings")["settings"]["smtp_port"], 443)

    def test_smtp_settings_save_succeeds_while_archive_disk_is_missing(self):
        storage_check = Mock(side_effect=InboxError("storage_unavailable", "disk missing"))
        app = Application(self.config, self.root / "run", storage_check)
        saved = app.dispatch("save_settings", {"settings": {
            "smtp_enabled": True, "forward_existing": True,
            "smtp_from": "router@example.test", "smtp_to": "inbox@example.test",
        }})
        self.assertTrue(saved["ok"])
        self.assertTrue(saved["settings"]["smtp_enabled"])
        self.assertTrue(saved["settings"]["forward_existing"])
        storage_check.assert_not_called()
        self.assertTrue((self.root / "run/sync.request").exists())
        reloaded = app.dispatch("get_settings")
        self.assertTrue(reloaded["settings"]["smtp_enabled"])
        self.assertEqual(reloaded["settings"]["smtp_to"], "inbox@example.test")
        status = app.status()
        self.assertFalse(status["storage"]["available"])
        self.assertEqual(status["storage"]["error"], "disk missing")
        self.assertTrue(status["smtp"]["enabled"])

    @unittest.skipUnless(os.name == "posix", "Linux mount inspection")
    def test_default_unmounted_media_rejected(self):
        with self.assertRaises(InboxError):
            persistent_storage("/mnt/a-volume-that-is-not-mounted/sms")

    def test_collection_survives_one_store_failure_without_erasing_archive(self):
        class FakeModem:
            def modems(self):
                return {"modem0": MODEM}

            def messages(self, modem_id, storage):
                if storage == "SM":
                    raise InboxError("modem_error", "SIM store unavailable")
                return MODEM, [sms()]

        app = Application(self.config, self.root / "run", allow_storage, modem=FakeModem())
        result = app.collect_once()
        self.assertFalse(result["ok"])
        self.assertEqual(result["inserted"], 1)
        status = app.status()
        self.assertEqual(status["counts"]["total"], 1)
        self.assertEqual(status["modems"][0]["stores"]["ME"]["count"], 1)
        self.assertIn("SIM store unavailable", status["service"]["last_error"])
        self.assertTrue(status["service"]["running"])

    def test_missing_at_transport_never_calls_sms_api(self):
        client = ModemClient()
        client.call = Mock(return_value={"modems": {"modem0": dict(MODEM, state="ABSENT", at_tty=None)}})
        with self.assertRaises(InboxError):
            client.messages("modem0", "ME")
        self.assertEqual(client.call.call_count, 1)
        self.assertEqual(client.call.call_args.args[0], "status")

    def test_rpc_cli_signature_is_valid_json(self):
        result = subprocess.run([sys.executable, str(BACKEND / "cli.py"), "list"], capture_output=True, text=True, check=True)
        signatures = json.loads(result.stdout)
        self.assertIn("save_settings", signatures)
        self.assertEqual(signatures["save_settings"], {"settings": {}})

    def test_concurrent_heartbeats_preserve_collector_and_delivery_fields(self):
        app = Application(self.config, self.root / "run", allow_storage)
        app.heartbeat(collector_value="old", delivery_value="old")
        first_writing = threading.Event()
        release_first = threading.Event()
        second_attempted = threading.Event()
        second_reading = threading.Event()
        original_read = core.read_json
        original_write = core.atomic_json
        errors = []

        def controlled_read(path, default):
            if threading.current_thread().name == "heartbeat-delivery":
                second_reading.set()
            return original_read(path, default)

        def controlled_write(path, value):
            if threading.current_thread().name == "heartbeat-collector":
                first_writing.set()
                if not release_first.wait(2):
                    raise RuntimeError("test writer was not released")
            return original_write(path, value)

        def update(fields, attempted=None):
            try:
                if attempted:
                    attempted.set()
                app.heartbeat(**fields)
            except Exception as error:
                errors.append(error)

        first = threading.Thread(target=update, name="heartbeat-collector",
                                 args=({"collector_value": "new", "modems": [{"id": "latest"}]},))
        second = threading.Thread(target=update, name="heartbeat-delivery",
                                  args=({"delivery_value": "new"}, second_attempted))
        with patch("core.read_json", side_effect=controlled_read), patch("core.atomic_json", side_effect=controlled_write):
            try:
                first.start()
                self.assertTrue(first_writing.wait(1))
                second.start()
                self.assertTrue(second_attempted.wait(1))
                self.assertFalse(second_reading.wait(0.05), "concurrent read escaped the heartbeat lock")
            finally:
                release_first.set()
                first.join(timeout=2)
                if second.ident is not None:
                    second.join(timeout=2)
        self.assertFalse(errors)
        self.assertFalse(first.is_alive())
        self.assertFalse(second.is_alive())
        state = original_read(app.runtime / "status.json", {})
        self.assertEqual(state["collector_value"], "new")
        self.assertEqual(state["delivery_value"], "new")
        self.assertEqual(state["modems"], [{"id": "latest"}])

    def test_blocked_smtp_does_not_block_collection_or_bounded_shutdown(self):
        entered_smtp = threading.Event()
        release_smtp = threading.Event()
        repeated_collection = threading.Event()
        stop = threading.Event()
        failures = []

        class FakeModem:
            def modems(self):
                return {"modem0": MODEM}

            def messages(self, modem_id, storage):
                return MODEM, [sms()] if storage == "ME" else []

        class BlockingDelivery:
            def send(self, settings, message):
                entered_smtp.set()
                if not release_smtp.wait(5):
                    raise RuntimeError("test SMTP was not released")

        class ObservedApplication(Application):
            collections = 0

            def collect_once(self):
                result = super().collect_once()
                if entered_smtp.is_set():
                    self.collections += 1
                    if self.collections >= 3:
                        repeated_collection.set()
                return result

        self.config.save({"smtp_enabled": True, "forward_existing": True,
                          "smtp_from": "router@example.test", "smtp_to": "inbox@example.test"})
        app = ObservedApplication(self.config, self.root / "run", allow_storage,
                                  modem=FakeModem(), delivery=BlockingDelivery(), clock=lambda: self.time)
        # Accelerate only the runner's scheduling clock; collection, SQLite and
        # the SMTP block are real. This exercises several configured intervals.
        runner = DaemonRunner(app, stop, monotonic=lambda: time.monotonic() * 100,
                              tick=0.01, delivery_interval=0.01, join_timeout=0.05)

        def run():
            try:
                runner.run()
            except Exception as error:
                failures.append(error)

        thread = threading.Thread(target=run)
        thread.start()
        try:
            self.assertTrue(entered_smtp.wait(2))
            self.assertTrue(repeated_collection.wait(2), "SMTP blocked repeated modem scans")
            self.assertFalse(release_smtp.is_set())
            stop.set()
            thread.join(timeout=1)
            self.assertFalse(thread.is_alive(), "shutdown waited for SMTP")
            self.assertFalse(failures)
            state = core.read_json(app.runtime / "status.json", {})
            self.assertEqual(state["pid"], 0)
            self.assertTrue(state["stopped"])
            row = app.archive().messages()["messages"][0]
            self.assertEqual(row["forward_status"], "sending")
            self.assertEqual(row["forward_attempts"], 1)
        finally:
            stop.set()
            release_smtp.set()
            thread.join(timeout=2)
            if runner.delivery_thread:
                runner.delivery_thread.join(timeout=2)
        self.assertEqual(core.read_json(app.runtime / "status.json", {})["pid"], 0)


class SMTPHandler(socketserver.StreamRequestHandler):
    def handle(self):
        self.wfile.write(b"220 local test SMTP\r\n")
        data = []
        receiving = False
        while True:
            line = self.rfile.readline()
            if not line:
                return
            if receiving:
                if line == b".\r\n":
                    self.server.messages.append(b"".join(data))
                    self.wfile.write(b"250 queued\r\n")
                    receiving = False
                else:
                    data.append(line)
                continue
            command = line.upper().split(b" ", 1)[0].strip()
            if command in (b"EHLO", b"HELO"):
                self.wfile.write(b"250-local test\r\n250 SIZE 1000000\r\n")
            elif command in (b"MAIL", b"RCPT", b"RSET", b"NOOP"):
                self.wfile.write(b"250 ok\r\n")
            elif command == b"DATA":
                data = []
                self.wfile.write(b"354 send data\r\n")
                receiving = True
            elif command == b"QUIT":
                self.wfile.write(b"221 bye\r\n")
                return
            else:
                self.wfile.write(b"500 unsupported\r\n")


class SMTPTests(unittest.TestCase):
    setUp = BackendCase.setUp
    tearDown = BackendCase.tearDown
    import_sms = BackendCase.import_sms

    def test_partial_recipient_failure_only_retries_failed_recipient(self):
        self.config.save({"smtp_enabled": True, "smtp_from": "router@example.test", "smtp_to": "one@example.test,two@example.test"})
        self.import_sms([sms()])
        identifier = self.archive.messages()["messages"][0]["id"]
        self.archive.retry(identifier)
        client = Mock()
        client.send_message.side_effect = [{"two@example.test": (450, b"try later")}, {}]
        factory = Mock(return_value=client)
        app = Application(self.config, self.root / "run", allow_storage, delivery=SMTPDelivery(ssl_factory=factory), clock=lambda: self.time)
        self.assertEqual(app.deliver_once(), 0)
        self.assertEqual(client.send_message.call_args.kwargs["to_addrs"], ["one@example.test", "two@example.test"])
        self.time += 20
        restarted = Application(self.config, self.root / "run", allow_storage, delivery=SMTPDelivery(ssl_factory=factory), clock=lambda: self.time)
        self.assertEqual(restarted.deliver_once(), 1)
        self.assertEqual(client.send_message.call_args.kwargs["to_addrs"], ["two@example.test"])
        self.assertEqual(self.archive.overview()["counts"]["forwarded"], 1)

    def test_actual_controlled_delivery_is_acknowledged_and_not_repeated(self):
        class PlainForTest(smtplib.SMTP):
            def __init__(self, host, port, timeout, context):
                self.test_context = context
                super().__init__(host, port, timeout=timeout)

        server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), SMTPHandler)
        server.messages = []
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            settings = {"smtp_enabled": True, "smtp_host": "127.0.0.1", "smtp_port": server.server_address[1],
                        "smtp_from": "router@example.test", "smtp_to": "inbox@example.test"}
            self.config.save(settings)
            self.import_sms([sms("测试中文短信\n<never html>")])
            identifier = self.archive.messages()["messages"][0]["id"]
            self.archive.retry(identifier)
            delivery = SMTPDelivery(ssl_factory=PlainForTest)
            app = Application(self.config, self.root / "run", allow_storage, delivery=delivery, clock=lambda: self.time)
            self.assertEqual(app.deliver_once(), 1)
            self.assertEqual(app.deliver_once(), 0)
            self.assertEqual(len(server.messages), 1)
            received = BytesParser(policy=policy.default).parsebytes(server.messages[0])
            self.assertIn("测试中文短信", received.get_body().get_content())
            self.assertIn("<never html>", received.get_body().get_content())
            self.assertEqual(received["X-SMS-Archive-ID"], identifier)
            restarted = Archive(self.settings["data_dir"], allow_storage)
            self.assertEqual(restarted.overview()["counts"]["forwarded"], 1)
            self.assertEqual(restarted.messages()["messages"][0]["forward_status"], "sent")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_port_443_uses_verified_direct_tls_and_starttls_remains_available(self):
        settings = copy.deepcopy(DEFAULTS)
        settings.update(smtp_from="router@example.test", smtp_to="inbox@example.test")
        client = Mock()
        client.send_message.return_value = {}
        factory = Mock(return_value=client)
        delivery = SMTPDelivery(ssl_factory=factory)
        delivery.send(settings)
        self.assertEqual(factory.call_args.args, ("mail.smtp2go.com", 443))
        context = factory.call_args.kwargs["context"]
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, 2)
        client.starttls.assert_not_called()
        start = Mock(return_value=client)
        settings["smtp_security"] = "starttls"
        SMTPDelivery(starttls_factory=start).send(settings)
        client.starttls.assert_called_once()

    def test_smtp_failure_is_redacted_and_durable(self):
        self.config.save({"smtp_enabled": True, "smtp_from": "router@example.test", "smtp_to": "inbox@example.test",
                          "smtp_username": "private-user", "smtp_password": "private-token"})
        self.import_sms([sms()])
        identifier = self.archive.messages()["messages"][0]["id"]
        self.archive.retry(identifier)
        delivery = Mock()
        delivery.send.side_effect = smtplib.SMTPAuthenticationError(535, b"private-user private-token")
        app = Application(self.config, self.root / "run", allow_storage, delivery=delivery, clock=lambda: self.time)
        self.assertEqual(app.deliver_once(), 0)
        overview = self.archive.overview()
        self.assertEqual(overview["counts"]["failed"], 1)
        serialized = json.dumps(overview)
        self.assertNotIn("private-token", serialized)
        self.assertNotIn("private-user", serialized)


if __name__ == "__main__":
    unittest.main()
