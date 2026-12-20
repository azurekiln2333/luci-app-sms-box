# Verification evidence

## Device and archive

- Date: 2026-10-25 local time. Device: user's Kwrt/OpenWrt x86_64 with Quectel EC200U, wwand and LuCI.
- Deployed native LuCI resources, menu, rpcd ACL/wrapper, Python backend, private defaults and procd service.
- `ubus -v list luci.sms` exposes all nine intended methods. `status` reports actual total11, SM0 and ME11; all archived records are actual modem results.
- Database is `/mnt/sda4/sms-inbox/inbox.sqlite3` on mounted ext4. Directory0700, database0600; `PRAGMA integrity_check` returns ok.
- Actual new-daemon restart preserves count11 and read/star flags; temporary verification flags restored. Repeated background scans still total11.
- New service is procd-managed and enabled at boot. No router reboot performed. Existing fstab has anonymous auto-mount enabled and an explicit sda4 entry disabled; immediate availability after a full hardware reboot has not been tested.

## SMTP and API

- From the router, verified SMTP_SSL connection to mail.smtp2go.com:443, certificate validation enabled, TLSv1.3 and SMTP EHLO/auth features observed. STARTTLS is not appropriate on that443 listener.
- Controlled SMTP socket server tests prove actual DATA delivery of Unicode SMS, acknowledgment/dedup and partial-recipient retry. No external recipient or user account is configured; real mailbox receipt has not been claimed.
- Authenticated LuCI HTTP page responds200 and includes new view. JavaScript/CSS resources respond200. Authenticated HTTP RPC returns11 messages, correct443/tls defaults, omits password, preserves star on read mutation and rejects invalid port70000 without changing stored port443.

## Checks and remaining work

- Final22 backend tests passed on router, including Linux mount checks. Locally22 ran with the Linux-only mount test skipped. Python compilation and native JS syntax checks passed.
- Final mocked DOM behavior suite passed, including250-row polling without pagination loss and retention of recipient/password edits during an in-flight save. Four reviewed defects were fixed and independently re-reviewed: pagination, pending-save edits, settings save while disk is absent, and SMTP blocking collection.
- SMTP delivery runs in a separate worker with batch size1. A regression using real Application/SQLite proves repeated collection continues while SMTP is blocked, shutdown is bounded, and the sending lease survives. Concurrent heartbeat updates preserve collector and delivery fields.
- Final deployment backup: `/root/sms-inbox-backups/20261024T174320Z`. Existing private settings were preserved. All product resources were deployed; HTTP JS/CSS SHA-256 hashes match the workspace.
- After final deployment, authenticated LuCI view returned200 and authenticated HTTP RPC confirmed service running, archive11, disk available, empty collector error, password omitted, and mail.smtp2go.com:443/tls defaults. Background scan timestamp advanced over six seconds with archive count unchanged; SQLite integrity remained ok and database mode0600. Verified SMTP_SSL handshake again negotiated TLSv1.3.
- Browser inventory on final retry returned no available apps or browsers. Earlier Windows Computer Use helper stopped because it could not determine the current browser URL confidently. No rendered desktop/mobile verification has been completed, and no alternative browser automation was used to bypass that stop. This acceptance item remains open.
- OpenWrt SDK compilation has not been run: no SDK in workspace. A standalone script-only all-architecture IPK has now been built and verified with real target opkg; see below.
- No source SMS deleted, no cellular network config changed, no SMTP credentials stored in the repository, and no external email sent.

## IPK artifact

- Produced `artifacts/luci-app-sms-inbox_1.0.0-r1_all.ipk` and `.ipk.sha256` using `python tools/build_ipk.py`. SHA-256: `1f2954a1e9afb0a1753535db4c73ec1a23d91a003fc8815f274287313a2f6467`.
- Makefile is the shared metadata/lifecycle source; SDK and standalone versions use1.0.0-r1. The builder packages the existing root/htdocs payload with numeric root ownership, private config modes, conffiles and guarded install/remove scripts. It excludes bytecode caches and refuses active SMTP defaults.
- Five packaging regressions pass: archive/metadata/dependencies, paths/modes/owners/private defaults, shared scripts/conffiles, cache filtering/reproducibility/checksum and rejection of SMTP secrets. The full local suite ran27 tests successfully with the Linux-only mount check skipped; frontend behavior/syntax and Python compilation still pass. Final canonical-version packaging tests were independently repeated and passed.
- Router `opkg --noaction install /tmp/luci-app-sms-inbox_1.0.0-r1_all.ipk` accepted the container, architecture and actual installed dependencies. The artifact and checksum are also available under router `/tmp`.
- Actual device opkg installed, force-reinstalled and removed the package under a dedicated `/tmp/sms-inbox-ipk-check-*` offline root, using `--nodeps` because the temporary root contains no dependencies. Default443/tls, file permissions and payload placement were correct. A modified configuration survived reinstall and removal; a test SQLite archive survived removal. No live service restart occurred: PID and private config hash remained unchanged, service was running and actual archive count remained11.
- Device package manager: opkg80503d94 (2025-11-05), Kwrt25.12-SNAPSHOT x86_64. This validates the generated package on the supplied firmware without claiming an SDK build or a live reinstall.
