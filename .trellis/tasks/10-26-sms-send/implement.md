# Execution

1. [x] Read current SMS specs and inspect the installed wwand read-only API/source.
2. [x] Record bounded compose requirements, RPC/error contracts and separate ownership.
3. [x] Implement backend modems/send_sms, validation, readiness/partial/unknown handling, CLI and ACL with focused regressions.
4. [x] Implement third top tab and compose form with genuine module data, draft retention and pending/result states; update strict native-DOM preview/browser tests.
5. [x] Independently review integrated behavior and run Python, frontend and real browser checks; inspect desktop/mobile.
6. [x] Update specs/README and release r3 metadata/package tests; build with current SOURCE_DATE_EPOCH and audit payload.
7. [x] Back up device r2 state, simulate/install r3 and verify actual HTTP/resources/RPC/ACL/service/archive/config without sending a real SMS.
8. [x] Record final artifact/checksum/screenshots/deployment evidence and remaining real-send verification limitation.

Validation: python -m unittest discover -s tests -v; node --check htdocs/luci-static/resources/view/sms-inbox.js; node tests/test_frontend.js; node tests/ui-browser.js. Avoid duplicate full runs unless changed code or a new failure warrants them. Preserve unrelated shared-workspace work. Do not run actual SMS send or SMTP test against external recipients.
