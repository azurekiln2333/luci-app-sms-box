# SMS sending page deployed

Completed on October 26, 2026. Installed package on 10.0.0.1 is `luci-app-sms-inbox 1.0.0-r3`.

## Delivered behavior

- Existing route `admin/services/sms-inbox`, with horizontal tabs in order 短信列表 / 发送短信 / 邮件转发 and no plugin sidebar. The new fragment is `#send`.
- Compose uses the real safe module list, one destination and a Unicode body, with character count, multipart hint, pending lock and explicit accepted/failed/partial/unknown outcomes.
- Drafts and results survive polling, module refresh and tab history. Typing pins the chosen module; a missing module cannot silently switch the draft to another SIM. Failure preserves the draft; confirmed acceptance clears the submitted body and keeps the destination.
- The backend validates before any send, rechecks module readiness, invokes the installed wwand adapter once with the exact three fields, preserves confirmed partial counts and never automatically retries. Sending is a write ACL action and does not require or modify the incoming archive or SMTP settings.

## Artifact and audit

- `artifacts/luci-app-sms-inbox_1.0.0-r3_all.ipk`, 40,972 bytes.
- SHA256: `0b7514dcc9ff3d12777713549111f2b9a9be7062c65d86c3fec7ff152c2b26bb`.
- Built with explicit current UTC SOURCE_DATE_EPOCH `1793008561`.
- Every packaged byte and mode matches the reviewed workspace. Exactly five payload files differ from r2: core.py, cli.py, the ACL, the production view and its CSS. Default configuration and menu bytes remain identical; genuine wwand dependency remains present.
- Actual installed files and authenticated HTTP JS/CSS hashes match the reviewed payload.

## Backup and preservation

- Fresh r2 product/config files, consistent SQLite snapshot and private row-hash manifest are on the router at `/root/sms-inbox-backups/20261026T085100Z-sms-send-r2`.
- All 34 baseline message identities/content remain intact, 16 remain unread, database integrity is ok. This fresh baseline supersedes the earlier redesign's 33-message snapshot.
- Current configuration remains byte-identical to this fresh baseline: SHA256 `33358d76fdb9a0dd523047f3048ed834c5d285c1a954a9b3399ad7f6d5dceaa7`; directory/file permissions remain 0700/0600.
- wwand remains `1.7.0_pre15-r74`, original PID 3881; ucode remains `2026.01.16~85922056-r2`. No modem/runtime upgrade occurred.
- Collector is running, scans advance at the saved five-second interval, disk is available and last_error is empty.

## Verification

- Independent full-scope review passed; malformed send replies were fixed to retain drafts and report unknown outcomes. See `review.md`.
- Python: 63 tests pass, two Windows platform skips. On target Linux, all 21 controlled send tests and the actual unmounted-media guard pass in an isolated temporary tree.
- JavaScript syntax and Node behavior pass. Actual Chromium: 180 passed, zero failed. Desktop, mobile, 360px, pending/partial/unknown screenshots were inspected.
- Target opkg no-action upgrade succeeds with empty stderr and no dependency errors. Normal upgrade installs r3. Installation reports a preserved conffile (`config.json-opkg`) and the previously observed procd missing-service/shift warning; actual service/RPC/config/archive verification passes afterward. No dependency bypass was used.
- Real rpcd registers `modems`/`send_sms`; module read returns ready Quectel EC200U. Deliberately empty sending arguments return invalid_arguments without transmitting. Installed ACL restricts sending to write permissions.
- Authenticated target Chromium passes 17 checks with five masked screenshots, no JS errors and no mutation requests. Verifies tabs/history/keyboard/deep link, real modem choices, code-point count, draft retention, no plugin sidebars/placeholders/overflow and reachable mobile send control.
- Target verifier was refined to scroll instantly past the theme's fixed navigation and reload for a fresh-document deep-link check; same-document navigation correctly retains drafts. No production change was needed for these harness corrections.

No real SMS was transmitted or SMTP test invoked by implementation/verification. Module acceptance and recipient delivery remain distinct; a recipient transmission test requires a user-provided destination and body.

## Evidence

- `review.md`, `device-baseline.json`, `verify-router-send.cjs`.
- `artifacts/ui-send/review-browser.log` and desktop/mobile result screenshots.
- `artifacts/device-sms-send/package-audit-r3.json`, `noaction-r3.json`, `install-r3.json`, `post-deploy.json`, `collector-advancing.json`.
- `artifacts/device-sms-send/linux-send-tests.log`, `linux-mount-tests.log`, `live-browser-checks.json`, `live-*.png`.

Prior redesign artifacts and task records are preserved. No git commit, archive auto-commit or upstream publication was performed; unrelated untracked work remains untouched.
