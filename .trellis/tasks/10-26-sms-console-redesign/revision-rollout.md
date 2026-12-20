# Deployed revision — top tabs and wwand compatibility

Completed at 2026-10-26T05:06:33+00:00. The October 26 user revision has been implemented and deployed on 10.0.0.1. Existing first-iteration review/audit files are preserved.

## Result

- One existing LuCI route, `admin/services/sms-inbox`, opens directly on the full-width message list. Horizontal category/source tags filter it.
- SMS list and mail forwarding share one Dr.COM-style top tab strip. Fragment deep links and browser history work.
- All plugin sidebars, permanent detail columns and SMTP asides are removed. Details open on demand. Forwarding settings, archive settings and recent deliveries stay in the main flow.
- Native LuCI compatibility was verified against captured E/create/append implementations. Optional nodes no longer show `null`; dynamic SMS/error text retains literal markup/entities without becoming HTML.

## Package and deployment

- Final package: `artifacts/luci-app-sms-inbox_1.0.0-r2_all.ipk` (36292 bytes).
- SHA256: `630713a04b9669086ad75a1586b2322c3b2460070812413f7ba993f173e8b5d3`.
- Package built with current UTC SOURCE_DATE_EPOCH 1792990818; package resources match the workspace and the actual authenticated HTTP responses.
- Original private configuration/files and a consistent SQLite snapshot are backed up on the router under `/root/sms-inbox-backups/20261026T030558Z-tabs-compat`.
- Initial normal upgrade and final reviewed same-version reinstall both completed without dependency errors. The final no-action simulation has empty stderr. Reinstall uses `--force-reinstall` to replace the unpublished r2; no dependency bypass flags are used.
- Device procd emits a missing-service/shift warning during package lifecycle stop/restart. This did not prevent the new collector from starting. Final rpcd/service checks and an advancing scan confirm the actual running state.

## Actual compatibility repair

Only the affected wwand record's ucode floor changed from `2026.01.16` to `2026.01.16~`. Gzip was detected by magic; `/var/opkg-lists` resolves to `/tmp/opkg-lists` on this firmware. The exact original index is backed up by manifest:

`/root/sms-inbox-backups/wwand-opkg-compat/20261026T035147Z-97ba5079/manifest.json`

The installed-package database and configuration hashes were unchanged by the index repair. Core ucode remains `2026.01.16~85922056-r2`; wwand remains `1.7.0_pre15-r74`, running with the original PID 3881. The corrected candidate IPK was separately simulated successfully and supplied under `artifacts/wwand-compat/`; it was not installed as part of the SMS UI deployment.

A subsequent `opkg update` can restore the upstream metadata. The packaged command `python3 /usr/lib/sms-inbox/opkg_compat.py --apply` reapplies the guarded fix. The source patch and corrected IPK are supplied; the remote feed has not been changed. The packaged tool's final dry-run has zero remaining changes.

## Preservation and verification

- All 33 baseline IDs and message identity/sender/body/timestamp/source content are preserved; database integrity is `ok`.
- Configuration SHA256 remains `6b6a25ca5b31084d418298554d7b758f8b14f5a67b5be1a6f6795262ed525597`.
- SMS collector is running, scans advance at the saved five-second interval, storage is available and last_error is empty.
- Frontend syntax/behavior pass; actual Chromium with the target DOM contract reports 112 passed, 0 failed.
- Python suite reports 42 tests OK with two Windows platform skips. Target Linux compatibility tests pass 15/15 without skips, including lock conflict; the target Linux unmounted-media guard also passes.
- Authenticated live desktop/mobile browser verification passes 7 checks, including two tabs, back/deep link, no plugin sidebars, full-width list, no placeholders/overflow, and reachable mobile save/test buttons. No JS errors. Five live screenshots were visually inspected; private fields and SMS content are masked. No real SMS was opened/changed and no test email was sent by live verification.

## Evidence

- `revision-review.md`: independent implementation review and fixes.
- `artifacts/device-tabs-compat/compat-dry-run.json`, `compat-apply.json`, `compat-index.diff`, `pre-apply.json`, `post-apply.json`.
- `artifacts/device-tabs-compat/linux-compat-tests.log`, `linux-mount-test.log`.
- `artifacts/device-tabs-compat/package-audit-r2.json`, `sms-final-noaction.json`, `wwand_corrected-noaction.json`, `reinstall-r2.json`.
- `artifacts/device-tabs-compat/post-deploy.json`, `collector-advancing.json`, `live-browser-checks.json`, `native-dom.json`, `live-*.png`.

All acceptance criteria are met. No git commit, task archive auto-commit or upstream publication was performed; unrelated untracked project work is preserved.
