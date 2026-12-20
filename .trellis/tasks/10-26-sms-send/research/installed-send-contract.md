# Installed wwand SMS sending

Read-only inspection on 10.0.0.1 confirmed wwand 1.7.0_pre15-r74 exposes `modem_sms_send` with string fields modem, number and text. Existing modem process PID remains 3881. Source snapshots in this directory came from the installed device, not an assumed latest release.

- `device-ubus.uc` wraps successful values as `{ok:true,...result}` and errors as `{ok:false,...error}`.
- `device-sms.uc`, `sms_send()` around line 426, uses QMI WMS RAW_SEND when available, otherwise AT+CMGS. A native MBIM-only module without AT has no native send path and returns unsupported_on_backend.
- The same function returns `{parts,refs}` after accepted segments, or a backend error with confirmed earlier `sent` count. AT responses can contain no individual reference even after accepted segments; refs length need not equal parts.
- `device-sms_pdu.uc` encodes GSM7 or UCS2/UTF16 and segments automatically. GSM7 limits are 160/153 septets and UCS2 limits 70/67 units. Preserve its encoding and do not add a second encoder in the application.
- The destination encoder strips non-digits; the application's stricter optional-plus ASCII-digit validation must precede dispatch.
- Native LuCI HTTP RPC defaults to 60 seconds while an outgoing operation may take longer. A lost reply is an unknown outcome and must never trigger an automatic resend.

The new rollout baseline was freshly backed up from installed r2 under `/root/sms-inbox-backups/20261026T085100Z-sms-send-r2`. It includes private product/config files, a consistent SQLite snapshot, and a private row-hash manifest. Baseline is 34 messages, 16 unread, database integrity ok. The public summary is `../device-baseline.json`; private data stays on the router. This fresh baseline supersedes the previous redesign's 33-message/config baseline for preservation checks.

No real SMS or test SMTP message is authorized by this feature request. Adapter tests mock the subprocess boundary; deployed verification uses read RPCs and deliberately invalid inputs.
