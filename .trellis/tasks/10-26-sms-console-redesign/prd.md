# SMS inbox tabs and opkg compatibility revision

## Goal

Apply the user's October 26 revision to the existing SMS console: remove every plugin sidebar, open directly on the SMS list, use Dr.COM-style top tabs and filter tags, and fix the actual wwand/ucode opkg incompatibility.

## Confirmed facts

- Reference: `D:/MyNewProject/drcom/luci-drcom-auth`; its sections use LuCI top tabs. Read it as a reference only.
- Existing SMS root route is `admin/services/sms-inbox`. Existing RPC/state/data contracts remain applicable.
- Router 10.0.0.1 runs Kwrt 25.12-SNAPSHOT x86_64. Installed ucode is `2026.01.16~85922056-r2`; installed wwand `1.7.0_pre15-r74` is running.
- Candidate wwand `1.8.0_pre14-r82` requires `ucode (>= 2026.01.16)`. Device opkg rejects that floor but accepts `2026.01.16~`.
- Candidate validation emits the same unresolved dependency even during a simulated SMS-package reinstall. Holding wwand does not prevent candidate validation.
- Cached package lists are gzip data without a .gz extension. `/etc/opkg.conf` declares `/var/opkg-lists`.
- The deployed SMS view currently matches the previous artifact; service is healthy and the archive contained 33 messages at diagnosis.

## Requirements

1. Keep one LuCI menu entry. Default route shows the SMS list. Place SMS list and mail forwarding in one top tab strip modeled on the Dr.COM reference. Support an addressable selected tab without extra menu/route nesting.
2. Remove the outer console navigation, message-category sidebar, permanent message-detail column and SMTP aside. Remove the decorative delivery-route card. Show message details on demand; use the main content area for forwarding settings and recent deliveries.
3. Put All/Unread/Starred and source filters in horizontal tags above a full-width message list. Preserve search, pagination, selection, read/star/remove/copy/retry, polls and settings save/test/history behavior.
4. Preserve dirty fields, stale-response protection, text safety, password omission, keyboard operation, mobile usability and accessible selected states. Keep production data genuine.
5. Fix the opkg date-floor incompatibility while retaining the real wwand dependency and minimum ucode date. Provide a reusable repair tool, a source-level packaging patch and a corrected candidate IPK with unchanged payload. Do not bypass dependencies or change the reported ucode version.
6. Apply the narrowly scoped cached-index repair on the supplied router with a restorable backup. Demonstrate an SMS-package install simulation with no unresolved dependency output. Build and deploy the revised SMS UI/package after verification; preserve private configuration and the SMS archive.

## Acceptance criteria

- No plugin sidebar or duplicate navigation remains at desktop, intermediate or phone widths. The default screen is the list with horizontal filter tags.
- Top tabs and tags work by pointer and keyboard. Browser back/deep links, message actions, polling and unsaved SMTP edits behave correctly.
- Email settings and delivery history are reachable in the same single-column page, with no side panel.
- Tests cover the original ucode tilde mismatch and reject older ucode dates. Index repair preserves other packages and supports the device's gzip cache format. Corrected IPK preserves payload bytes and package lifecycle scripts.
- Real router package installation simulation reports no unresolved ucode/wwand dependency. Running modem service, saved settings and existing SMS are preserved.
- Revised JS/CSS, browser screenshots, package checksum, review and device evidence are available. No git commit or upstream publication is requested.

## Scope boundary

Change production view/CSS, preview/tests, packaging repair tools, source patch and relevant documentation. Repair the affected wwand feed metadata; provide the corrected upstream package artifact. The already-running modem daemon and core ucode need no upgrade for this UI. Do not change cellular/network settings, source SMS, SMTP accounts, the external reference repo, unrelated work or upstream repositories.

## Decision record

The latest user instruction supersedes the first console design's sidebar requirement. This is a revision of the existing in-progress task, so no new task is created. Existing completion/audit files retain the previous iteration's evidence.
