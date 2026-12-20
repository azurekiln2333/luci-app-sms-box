# Independent sending review

Status: full-scope local integrated review passed. No blocking findings remain. Packaging, deployment and read-only target verification remain owned by the main session.

## Findings (fixed)

- File: `htdocs/luci-static/resources/view/sms-inbox.js`, send-response handling in `sendSms`.
- Issue: a malformed success such as `{ok:true,parts:1,refs:[{}]}` was accepted and cleared the submitted draft. An incomplete failure such as `{ok:false}` was presented as a confirmed failure even though the result was invalid. This violated the existing invalid-reply/unknown-outcome contract.
- Fix: validate success reference elements and the documented message type; validate failure error, message, confirmed count and uncertainty types. Invalid replies now display an unknown outcome, retain the exact draft and preserve any valid confirmed `sent` count. Valid AT empty/null/short reference arrays remain accepted.
- Regressions: `tests/test_frontend.js` first reproduced the malformed-success failure, then passed with the fix. Added malformed success/failure and confirmed-count checks to both the Node behavior suite and the real Chromium desktop/mobile suite. Added a native number `checkValidity()` check so the HTML pattern agrees with the optional-plus validation used by JavaScript.

## Findings (not fixed)

- None. No confirmed backend, CLI, ACL, layout, routing, draft-state or remaining result-handling defects were found in the reviewed scope.
- Real recipient delivery remains intentionally untested: all send adapter/browser scenarios are controlled mocks. This is a verification limit, not an outstanding implementation finding.

## Reviewed contracts

- Traced `Application.dispatch` through `ModemClient.choices` / `send_sms`, CLI signatures and read/write ACLs. Sending does not consult or mutate archive/SMTP configuration.
- Compared the adapter with the captured installed `device-sms.uc` and `device-ubus.uc` paths. Exactly `modem`, `number` and `text` reach `wwand.modem_sms_send`; actual AT success may have fewer references than parts.
- Invalid destination, blank/over-limit/invalid Unicode/NUL body and invalid module arguments fail before modem status or sending. Fresh status rechecks selected-module readiness before dispatch.
- Confirmed earlier segment counts survive business and unknown outcomes. Nested AT/QMI timeouts, transport exceptions, nonzero process exits and malformed replies cannot claim success or trigger retry. Error output does not echo the number or body.
- Existing read-helper behavior remains unchanged. Tests cover command/timeout/error compatibility.
- Traced the production load/render/tab/history, independent compose refs, module refresh, pending lock/deduplication, submit and result paths. Initial discovery recovery may choose a first available module; an existing selected draft is pinned and cannot silently move to another SIM. Missing/unready selections remain visible and block sending; recovery preserves draft and result.
- Reviewed all three tabs and the single `admin/services/sms-inbox` route, scoped compose CSS and synthetic-only preview fixtures. No sidebar or second route was added. Existing list/filter/dialog focus, SMTP dirty-state and native DOM text/optional-child regressions remain covered by the browser suite.
- Inspected `desktop-send.png`, `mobile-send.png`, `desktop-send-partial.png` and `mobile-send-unknown.png` from `artifacts/ui-send/`. The full-width compose panel, horizontal tabs, controls, explanatory text and partial/unknown result panels remain visible and readable at desktop/phone sizes.
- README and both SMS specs already document the new RPCs, three-tab/draft/pending rules and invalid-result uncertainty, so the local fix needs no additional interface/spec change.

## Verification

- Backend syntax: pass, `python -m compileall -q root/usr/lib/sms-inbox tests/test_send_sms.py`.
- Python tests: pass, `python -m unittest discover -s tests -v`: 63 tests, 2 platform skips (Linux mount inspection and POSIX record locking on Windows).
- Target Linux controlled tests: pass, 21 send tests and 1 actual unmounted-media guard. Inspected the main-session records `artifacts/device-sms-send/linux-send-tests.log` and `linux-mount-tests.log`; these ran in an isolated `/tmp` tree with mocked send calls.
- JavaScript syntax: pass, `node --check htdocs/luci-static/resources/view/sms-inbox.js` and `node --check tests/ui-browser.js`.
- Frontend behavior: pass, `node tests/test_frontend.js`, after the review fix.
- Real Chromium: pass, `node tests/ui-browser.js`: **180 passed, 0 failed**, exit code 0 after the review fix. Complete independent rerun log: `artifacts/ui-send/review-browser.log`. Screenshots were regenerated in `artifacts/ui-send/`.
- Lint: not configured; Python/JavaScript syntax checks above pass. TypeCheck: not configured in this stdlib Python/plain JavaScript repository.
- No real SMS, external SMTP transmission, router access, deployment or commit was performed by this checker.
