#!/usr/bin/env python3
"""Deploy package files over SSH, preserving private config and archiving backups."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import getpass
import os
from pathlib import Path, PurePosixPath
import stat
import sys

import paramiko


PROJECT = Path(__file__).resolve().parents[1]
CONFIG = "/etc/sms-inbox/config.json"


def package_files():
    for base, prefix in ((PROJECT / "root", "/"), (PROJECT / "htdocs", "/www/")):
        for source in sorted(base.rglob("*")):
            if source.is_file() and "__pycache__" not in source.parts and source.suffix != ".pyc":
                yield source, prefix + source.relative_to(base).as_posix()


def exists(sftp, path):
    try:
        sftp.stat(path)
        return True
    except FileNotFoundError:
        return False


def mkdirs(sftp, path, mode=0o755):
    current = ""
    for part in PurePosixPath(path).parts:
        if part == "/":
            current = "/"
            continue
        current = current.rstrip("/") + "/" + part
        if not exists(sftp, current):
            sftp.mkdir(current, mode)


def run(client, command, timeout=180):
    _, stdout, stderr = client.exec_command(command, timeout=timeout)
    output = stdout.read().decode("utf-8", "replace")
    error = stderr.read().decode("utf-8", "replace")
    result = stdout.channel.recv_exit_status()
    if output.strip():
        print(output.rstrip())
    if error.strip():
        print(error.rstrip(), file=sys.stderr)
    if result:
        raise RuntimeError(f"Remote command failed ({result}): {command}")
    return output


def deploy(client, install_python=False, start=True):
    files = list(package_files())
    required = ("/usr/lib/sms-inbox/cli.py", "/usr/lib/sms-inbox/daemon.py",
                "/www/luci-static/resources/view/sms-inbox.js")
    destinations = {target for _, target in files}
    missing = set(required) - destinations
    if missing:
        raise RuntimeError(f"Application files are incomplete: {sorted(missing)}")
    if install_python:
        run(client, "opkg install python3", timeout=300)
    run(client, "/usr/bin/python3 -c 'import sqlite3, ssl, email, smtplib; print(\"Python runtime ready\")'")
    backup = "/root/sms-inbox-backups/" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    sftp = client.open_sftp()
    try:
        mkdirs(sftp, backup, 0o700)
        for source, target in files:
            if target == CONFIG and exists(sftp, target):
                print("Preserved private settings:", target)
                continue
            if exists(sftp, target):
                old_stat = sftp.stat(target)
                if not stat.S_ISREG(old_stat.st_mode):
                    raise RuntimeError(f"Refusing to replace non-regular target: {target}")
                backup_target = backup + target
                mkdirs(sftp, str(PurePosixPath(backup_target).parent), 0o700)
                with sftp.open(target, "rb") as previous, sftp.open(backup_target, "wb") as saved:
                    saved.write(previous.read())
                sftp.chmod(backup_target, stat.S_IMODE(old_stat.st_mode))
            mkdirs(sftp, str(PurePosixPath(target).parent))
            temporary = target + ".sms-inbox-new"
            sftp.put(str(source), temporary)
            mode = 0o600 if target == CONFIG else 0o755 if target.startswith(("/etc/init.d/", "/usr/libexec/rpcd/")) else 0o644
            sftp.chmod(temporary, mode)
            sftp.posix_rename(temporary, target)
            print("Installed:", target)
        sftp.chmod("/etc/sms-inbox", 0o700)
        sftp.chmod(CONFIG, 0o600)
    finally:
        sftp.close()
    run(client, "python3 -m compileall -q /usr/lib/sms-inbox")
    # LuCI uses generated suffixes for this disposable index cache. Its normal
    # package postinst invalidates the same prefix when registering new menus.
    run(client, "rm -f /tmp/luci-indexcache /tmp/luci-indexcache.*")
    run(client, "/etc/init.d/rpcd restart")
    if start:
        run(client, "/etc/init.d/sms-inbox enable")
        run(client, "/etc/init.d/sms-inbox restart")
    print("Backup directory:", backup)
    print("Open LuCI: /cgi-bin/luci/admin/services/sms-inbox")
    return backup


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True)
    parser.add_argument("--user", default="root")
    parser.add_argument("--port", type=int, default=22)
    parser.add_argument("--password-env", default="SMS_ROUTER_PASSWORD")
    parser.add_argument("--install-python", action="store_true")
    parser.add_argument("--no-start", action="store_true")
    args = parser.parse_args()
    password = os.environ.get(args.password_env) or getpass.getpass(f"SSH password for {args.user}@{args.host}: ")
    client = paramiko.SSHClient()
    client.load_system_host_keys()
    # Accept on this connection only; do not overwrite the user's known-hosts file.
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(args.host, port=args.port, username=args.user, password=password,
                   look_for_keys=False, allow_agent=False, timeout=15, auth_timeout=15)
    try:
        deploy(client, args.install_python, not args.no_start)
    finally:
        client.close()


if __name__ == "__main__":
    main()
