#!/usr/bin/python3
"""rpcd exec protocol; no secrets or message contents are printed to diagnostics."""
import json
import os
import sqlite3
import sys

from core import Application, InboxError

METHODS = {
    "status": {}, "messages": {"query": "", "store": "", "modem": "", "filter": "", "limit": 0, "offset": 0},
    "get_settings": {}, "save_settings": {"settings": {}},
    "update": {"id": "", "read": True, "starred": True}, "remove": {"id": ""},
    "sync": {}, "test_smtp": {}, "retry": {"id": ""},
    "modems": {}, "send_sms": {"modem": "", "number": "", "text": ""},
}


def main():
    os.umask(0o077)
    if len(sys.argv) == 2 and sys.argv[1] == "list":
        print(json.dumps(METHODS, separators=(",", ":")))
        return
    if len(sys.argv) != 3 or sys.argv[1] != "call" or sys.argv[2] not in METHODS:
        print(json.dumps({"ok": False, "error": "unknown_method", "message": "未知操作"}, ensure_ascii=False))
        return
    try:
        payload = sys.stdin.read(262145)
        if len(payload) > 262144:
            raise InboxError("invalid_arguments", "请求过大")
        arguments = json.loads(payload or "{}")
        result = Application().dispatch(sys.argv[2], arguments)
    except InboxError as error:
        result = {"ok": False, "error": error.code, "message": str(error)}
    except (ValueError, TypeError, OSError, sqlite3.Error):
        result = {"ok": False, "error": "service_error", "message": "操作失败，请检查磁盘挂载、配置及服务状态"}
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
