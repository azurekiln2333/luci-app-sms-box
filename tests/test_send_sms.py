"""Controlled outgoing-SMS checks; never invoke a real modem or SMTP server."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch


PROJECT = Path(__file__).resolve().parents[1]
BACKEND = PROJECT / "root/usr/lib/sms-inbox"
sys.path.insert(0, str(BACKEND))
import core
from core import Application, Archive, Config, DEFAULTS, InboxError, ModemClient

cli_spec = importlib.util.spec_from_file_location("sms_rpc_cli", BACKEND / "cli.py")
cli = importlib.util.module_from_spec(cli_spec)
cli_spec.loader.exec_module(cli)

MODEM = {"manufacturer": "Quectel", "model": "EC200U", "state": "REGISTERING",
         "at_tty": "/dev/ttyUSB0", "iccid": "private-sim", "imsi": "private-imsi",
         "imei": "private-device", "msisdn": "private-number"}
NUMBER = "+8613800000000"
BODY = "  你好，测试正文\n保留末尾空白  "


def completed(data, returncode=0):
    return subprocess.CompletedProcess([], returncode, json.dumps(data), "")


class SendSMSCase(unittest.TestCase):
    def setUp(self):
        self.client = ModemClient()
        self.client.call = Mock(return_value={"modems": {"modem0": dict(MODEM)}})

    def send(self, **changes):
        values = {"modem_id": "modem0", "number": NUMBER, "text": BODY}
        values.update(changes)
        return self.client.send_sms(**values)

    def test_safe_modem_choices_are_fresh_and_do_not_expose_identifiers(self):
        self.client.call.side_effect = [
            {"modems": {"modem0": dict(MODEM), "offline": dict(MODEM, state="ABSENT"),
                        "qmi": {"protocol": "qmi", "device": "/dev/cdc-wdm0"}, "bad": None}},
            {"modems": {"modem0": dict(MODEM, state="FAILED")}},
        ]
        app = Application(modem=self.client)
        choices = app.dispatch("modems")
        self.assertEqual(choices, {"ok": True, "modems": [
            {"id": "modem0", "label": "Quectel EC200U", "ready": True},
            {"id": "offline", "label": "Quectel EC200U", "ready": False},
            {"id": "qmi", "label": "qmi", "ready": True},
        ]})
        self.assertFalse(app.dispatch("modems")["modems"][0]["ready"])
        self.assertEqual(self.client.call.call_count, 2)
        self.assertTrue(all(call.args == ("status",) for call in self.client.call.call_args_list))
        self.assertNotIn("private-", json.dumps(choices))
        self.assertNotIn("ttyUSB", json.dumps(choices))

    def test_success_calls_exact_wwand_contract_once_and_preserves_whitespace(self):
        with patch.object(core.subprocess, "run", return_value=completed({"ok": True, "parts": 2, "refs": [0, 83]})) as run:
            result = self.send()
        self.assertEqual(result["ok"], True)
        self.assertEqual(result["parts"], 2)
        self.assertEqual(result["refs"], [0, 83])
        self.assertIn("不代表收件人已收到", result["message"])
        self.client.call.assert_called_once_with("status")
        run.assert_called_once()
        command = run.call_args.args[0]
        self.assertIsInstance(command, list)
        self.assertEqual(command[:-1], ["ubus", "-t", str(core.SMS_SEND_TIMEOUT), "call", "wwand", "modem_sms_send"])
        self.assertEqual(json.loads(command[-1]), {"modem": "modem0", "number": NUMBER, "text": BODY})
        self.assertEqual(run.call_args.kwargs["timeout"], core.SMS_SEND_TIMEOUT + 3)
        self.assertFalse(run.call_args.kwargs.get("shell", False))
        self.assertFalse(run.call_args.kwargs["check"])

    def test_invalid_number_or_modem_never_checks_status_or_sends(self):
        invalid = [("number", value) for value in (None, 123, True, "", "+", "1 23", "12,34", "++123",
                                                   "１２３", "12;reboot", " 123", "123\n", "1" * 21)]
        invalid += [("modem_id", value) for value in (None, 0, True, [], {}, "", " \n")]
        with patch.object(core.subprocess, "run") as run:
            for key, value in invalid:
                with self.subTest(key=key, value=value), self.assertRaises(InboxError) as raised:
                    self.send(**{key: value})
                self.assertEqual(raised.exception.code, "invalid_arguments")
        self.client.call.assert_not_called()
        run.assert_not_called()

    def test_invalid_unicode_blank_and_over_limit_bodies_never_send(self):
        with patch.object(core.subprocess, "run") as run:
            for text in (None, 7, True, [], "", " \t\n\u3000", "\x00", "before\x00after",
                         "a" * 1001, "🙂" * 1001, "broken\ud800"):
                with self.subTest(text=repr(text)), self.assertRaises(InboxError) as raised:
                    self.send(text=text)
                self.assertEqual(raised.exception.code, "invalid_arguments")
        self.client.call.assert_not_called()
        run.assert_not_called()

    def test_unicode_codepoint_and_number_boundaries_are_accepted(self):
        with patch.object(core.subprocess, "run", return_value=completed({"ok": True, "parts": 16, "refs": []})) as run:
            for number in ("0", "+0", "1" * 20, "+" + "1" * 20):
                self.assertTrue(self.send(number=number, text="🙂" * 1000)["ok"])
                self.assertEqual(json.loads(run.call_args.args[0][-1])["text"], "🙂" * 1000)

    def test_unknown_and_unready_modems_never_invoke_send(self):
        modems = [{}, {"modem0": None}]
        modems += [{"modem0": dict(MODEM, state=state)} for state in ("ABSENT", "INIT_TRANSPORT", "FAILED", "STOPPED")]
        modems.append({"modem0": dict(MODEM, at_tty=None)})
        with patch.object(core.subprocess, "run") as run:
            for current in modems:
                self.client.call.return_value = {"modems": current}
                with self.subTest(modems=current), self.assertRaises(InboxError) as raised:
                    self.send()
                self.assertIn(raised.exception.code, ("invalid_modem", "modem_offline"))
        run.assert_not_called()

    def test_status_is_rechecked_after_a_previous_ready_selection(self):
        self.client.call.side_effect = [
            {"modems": {"modem0": MODEM}}, {"modems": {"modem0": dict(MODEM, state="ABSENT")}},
        ]
        self.assertTrue(self.client.choices()[0]["ready"])
        with patch.object(core.subprocess, "run") as run, self.assertRaises(InboxError):
            self.send()
        run.assert_not_called()
        self.assertEqual(self.client.call.call_count, 2)

    def test_business_failure_keeps_confirmed_parts_but_no_private_details(self):
        for sent in (0, 2):
            reply = {"ok": False, "error": "qmi", "sent": sent,
                     "detail": {"command": NUMBER, "private_body": BODY}}
            with self.subTest(sent=sent), patch.object(core.subprocess, "run", return_value=completed(reply)) as run:
                result = self.send()
            self.assertFalse(result["ok"])
            self.assertEqual(result["sent"], sent)
            self.assertNotIn("uncertain", result)
            self.assertEqual(result["error"], "sms_send_failed")
            self.assertNotIn(BODY, json.dumps(result, ensure_ascii=False))
            self.assertNotIn(NUMBER, json.dumps(result))
            run.assert_called_once()

    def test_invalid_sent_counts_are_not_reported_as_confirmed(self):
        for count in (-1, True, "2", 1.5, None):
            with self.subTest(count=count), patch.object(core.subprocess, "run", return_value=completed({"ok": False, "error": "at", "sent": count})):
                self.assertNotIn("sent", self.send())

    def test_transport_failure_or_timeout_is_unknown_and_never_retried(self):
        errors = [OSError("private " + NUMBER + BODY),
                  subprocess.TimeoutExpired(["ubus", NUMBER, BODY], core.SMS_SEND_TIMEOUT)]
        for error in errors:
            with self.subTest(error=type(error).__name__), patch.object(core.subprocess, "run", side_effect=error) as run:
                result = self.send()
            self.assertFalse(result["ok"])
            self.assertTrue(result["uncertain"])
            self.assertEqual(result["error"], "sms_send_unknown")
            self.assertNotIn(NUMBER, json.dumps(result))
            self.assertNotIn(BODY, json.dumps(result, ensure_ascii=False))
            run.assert_called_once()

    def test_daemon_timeout_keeps_confirmed_partial_count(self):
        with patch.object(core.subprocess, "run", return_value=completed({"ok": False, "error": "timeout", "sent": 1})) as run:
            result = self.send()
        self.assertEqual(result["sent"], 1)
        self.assertTrue(result["uncertain"])
        run.assert_called_once()

    def test_wrapped_at_and_qmi_timeouts_remain_unknown_with_confirmed_parts(self):
        for backend, detail in (("at", "AT command timed out"), ("qmi", {"error": "timeout"}),
                                ("qmi", {"code": "ETIMEDOUT"})):
            with self.subTest(backend=backend, detail=detail), patch.object(core.subprocess, "run", return_value=completed(
                    {"ok": False, "error": backend, "detail": detail, "sent": 1})) as run:
                result = self.send()
            self.assertTrue(result["uncertain"])
            self.assertEqual(result["sent"], 1)
            run.assert_called_once()

    def test_fresh_status_failure_never_dispatches_sms(self):
        self.client.call.side_effect = InboxError("modem_unavailable", "status unavailable")
        with patch.object(core.subprocess, "run") as run, self.assertRaises(InboxError) as raised:
            self.send()
        self.assertEqual(raised.exception.code, "modem_unavailable")
        run.assert_not_called()

    def test_nonzero_ubus_exit_remains_unknown_and_keeps_confirmed_count(self):
        with patch.object(core.subprocess, "run", return_value=completed({"ok": False, "error": "at", "sent": 2}, 7)) as run:
            result = self.send()
        self.assertTrue(result["uncertain"])
        self.assertEqual(result["sent"], 2)
        run.assert_called_once()

    def test_invalid_replies_never_claim_success_or_retry(self):
        replies = ["not json", "null", "[]", "{}", '{"ok":true}', '{"ok":false}',
                   '{"ok":false,"error":{"detail":"invalid"}}', '{"ok":true,"error":"at"}',
                   '{"ok":true,"parts":0,"refs":[]}', '{"ok":true,"parts":true,"refs":[]}',
                   '{"ok":true,"parts":1,"refs":"private"}',
                   '{"ok":true,"parts":1,"refs":[{"text":"private"}]}']
        for stdout in replies:
            with self.subTest(stdout=stdout), patch.object(core.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, stdout, "")) as run:
                result = self.send()
            self.assertFalse(result["ok"])
            self.assertTrue(result["uncertain"])
            self.assertNotIn("refs", result)
            run.assert_called_once()

    def test_modems_and_sending_do_not_require_archive_or_smtp_configuration(self):
        config = Mock()
        config.load.side_effect = InboxError("invalid_settings", "unavailable SMTP settings")
        storage = Mock(side_effect=InboxError("storage_unavailable", "disk missing"))
        app = Application(config=config, storage_check=storage, modem=self.client)
        app.archive = Mock(side_effect=AssertionError("must not open archive"))
        self.assertTrue(app.dispatch("modems")["ok"])
        with patch.object(core.subprocess, "run", return_value=completed({"ok": True, "parts": 1, "refs": [9]})):
            self.assertTrue(app.dispatch("send_sms", {"modem": "modem0", "number": NUMBER, "text": BODY})["ok"])
        config.load.assert_not_called()
        storage.assert_not_called()
        app.archive.assert_not_called()

    def test_outgoing_send_leaves_incoming_archive_config_and_runtime_untouched(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            settings = dict(DEFAULTS, data_dir=str(root / "archive"))
            config = Config(root / "private/config.json")
            config.save(settings)
            storage = lambda _path: {"filesystem": "test"}
            archive = Archive(settings["data_dir"], storage)
            archive.import_store("modem0", MODEM, "ME", [
                {"text": "existing incoming SMS", "sender": "10001", "timestamp": "2026-10-26 10:00:00", "index": 1}
            ], settings)
            before = {path.relative_to(root): path.read_bytes() for path in root.rglob("*") if path.is_file()}
            app = Application(config, root / "run", storage, modem=self.client)
            with patch.object(core.subprocess, "run", return_value=completed({"ok": True, "parts": 1, "refs": [9]})):
                self.assertTrue(app.dispatch("send_sms", {"modem": "modem0", "number": NUMBER, "text": BODY})["ok"])
            after = {path.relative_to(root): path.read_bytes() for path in root.rglob("*") if path.is_file()}
            self.assertEqual(before, after)
            self.assertEqual(archive.messages()["total"], 1)
            self.assertEqual(archive.messages()["messages"][0]["text"], "existing incoming SMS")
            self.assertEqual(archive.overview()["counts"]["pending"], 0)

    def test_cli_signature_and_acl_keep_sending_in_write_permissions_only(self):
        result = subprocess.run([sys.executable, str(BACKEND / "cli.py"), "list"], capture_output=True, text=True, check=True)
        methods = json.loads(result.stdout)
        self.assertEqual(methods["modems"], {})
        self.assertEqual(methods["send_sms"], {"modem": "", "number": "", "text": ""})
        acl = json.loads((PROJECT / "root/usr/share/rpcd/acl.d/luci-app-sms-inbox.json").read_text())
        permissions = acl["luci-app-sms-inbox"]
        read = permissions["read"]["ubus"]["luci.sms"]
        write = permissions["write"]["ubus"]["luci.sms"]
        self.assertIn("modems", read)
        self.assertNotIn("send_sms", read)
        self.assertIn("send_sms", write)
        self.assertEqual(set(methods), set(read) | set(write))

    def test_cli_preserves_partial_unknown_information_without_private_arguments(self):
        app = Application(modem=self.client)
        reply = completed({"ok": False, "error": "timeout", "sent": 2, "detail": BODY + NUMBER})
        output = io.StringIO()
        with patch.object(cli, "Application", return_value=app), patch.object(core.subprocess, "run", return_value=reply) as run, \
                patch.object(sys, "argv", ["cli.py", "call", "send_sms"]), \
                patch.object(sys, "stdin", io.StringIO(json.dumps({"modem": "modem0", "number": NUMBER, "text": BODY}))), \
                contextlib.redirect_stdout(output):
            cli.main()
        result = json.loads(output.getvalue())
        self.assertFalse(result["ok"])
        self.assertEqual(result["sent"], 2)
        self.assertTrue(result["uncertain"])
        self.assertNotIn(NUMBER, output.getvalue())
        self.assertNotIn("保留末尾", output.getvalue())
        run.assert_called_once()


class ExistingReadContractCase(unittest.TestCase):
    def test_read_command_timeout_and_success_are_unchanged(self):
        data = {"ok": True, "messages": []}
        with patch.object(core.subprocess, "run", return_value=completed(data)) as run:
            self.assertEqual(ModemClient().call("modem_sms_list", {"modem": "m", "storage": "SM"}, timeout=30), data)
        self.assertEqual(run.call_args.args[0], ["ubus", "-t", "30", "call", "wwand", "modem_sms_list", '{"modem":"m","storage":"SM"}'])
        self.assertEqual(run.call_args.kwargs["timeout"], 33)

    def test_read_failures_keep_the_original_error_codes(self):
        cases = [(completed({"ok": False, "error": "at"}), "modem_error"),
                 (subprocess.CompletedProcess([], 1, "", ""), "modem_unavailable"),
                 (subprocess.CompletedProcess([], 0, "not json", ""), "invalid_modem_reply")]
        for response, code in cases:
            with self.subTest(code=code), patch.object(core.subprocess, "run", return_value=response), self.assertRaises(InboxError) as raised:
                ModemClient().call("status")
            self.assertEqual(raised.exception.code, code)
        with patch.object(core.subprocess, "run", side_effect=subprocess.TimeoutExpired(["ubus"], 8)), self.assertRaises(InboxError) as raised:
            ModemClient().call("status")
        self.assertEqual(raised.exception.code, "modem_unavailable")


if __name__ == "__main__":
    unittest.main()
