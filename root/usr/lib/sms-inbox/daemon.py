#!/usr/bin/python3
"""procd-managed collector; refresh and forwarding keep running without LuCI."""
import os
import signal
import sqlite3
import sys
import threading
import time

from core import Application, InboxError, redact


class DaemonRunner:
    """Collect on the main loop; a slow SMTP server never occupies that loop."""

    def __init__(self, app=None, stop_event=None, monotonic=time.monotonic,
                 tick=1.0, delivery_interval=1.0, join_timeout=1.0):
        self.app = app or Application()
        self.stop_event = stop_event or threading.Event()
        self.monotonic = monotonic
        self.tick = tick
        self.delivery_interval = delivery_interval
        self.join_timeout = join_timeout
        self.delivery_thread = None

    def _delivery_loop(self):
        last_error = None
        while not self.stop_event.is_set():
            try:
                self.app.deliver_once(batch=1)
                self.app.heartbeat(delivery_error="")
                last_error = None
            except (InboxError, OSError, sqlite3.Error, ValueError) as error:
                detail = redact(error)
                self.app.heartbeat(delivery_error=detail)
                if detail != last_error:
                    print("sms-inbox delivery: " + detail, file=sys.stderr, flush=True)
                    last_error = detail
            self.stop_event.wait(self.delivery_interval)

    def _collect_loop(self):
        next_scan = 0
        last_error = None
        while not self.stop_event.is_set():
            request = self.app.runtime / "sync.request"
            requested = request.exists()
            if requested:
                try:
                    request.unlink()
                except FileNotFoundError:
                    pass
            try:
                settings = self.app.config.load()
                self.app.heartbeat(poll_interval=settings["interval"])
                now = self.monotonic()
                if requested or now >= next_scan:
                    self.app.collect_once()
                    next_scan = self.monotonic() + settings["interval"]
                last_error = None
            except (InboxError, OSError, sqlite3.Error, ValueError) as error:
                detail = redact(error)
                self.app.heartbeat(last_error=detail)
                if detail != last_error:
                    print("sms-inbox: " + detail, file=sys.stderr, flush=True)
                    last_error = detail
                next_scan = self.monotonic() + 5
            self.stop_event.wait(self.tick)

    def run(self):
        self.app.heartbeat()
        # A daemon thread allows procd shutdown to finish even when SMTP is in
        # a socket timeout. Its claimed SQLite lease survives and is retried
        # after expiry if the process exits before delivery is acknowledged.
        self.delivery_thread = threading.Thread(target=self._delivery_loop, name="sms-delivery", daemon=True)
        self.delivery_thread.start()
        try:
            self._collect_loop()
        finally:
            self.stop_event.set()
            self.delivery_thread.join(timeout=self.join_timeout)
            self.app.mark_stopped()


def main():
    os.umask(0o077)
    runner = DaemonRunner()

    def stop(_signum, _frame):
        runner.stop_event.set()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    runner.run()


if __name__ == "__main__":
    main()
