# Revision review — October 26, 2026

Scope: current `prd.md`, `design.md`, `implement.md`, `check.jsonl`, frontend/backend SMS contracts, the flat tab UI, the guarded wwand compatibility tool, source patch, derived IPK, packaging metadata and relevant documentation. The earlier `review.md` is preserved.

## Findings (fixed)

- File: `htdocs/luci-static/resources/view/sms-inbox.js`
  - Issue: opening an unread message marks it read and removes its row from the unread filter. Closing the native detail dialog then had no current row to focus; actual Chromium left focus on the hidden detail return button. The empty-list branch also retained stale row references.
  - Fix: clear row references before both empty and populated list rendering. When closing a previously open dialog, focus the current connected row if present, otherwise the message-list region. Ordinary closed-detail rendering does not move focus.
- File: `tests/ui-browser.js`
  - Issue: existing focus coverage only closed a dialog while its message remained in the list.
  - Fix: use the real view with the three-message fixture, filter to its only unread message, open it and wait for the list to empty, press Escape, and assert list focus plus absence of a stale row reference. Poll afterward and assert the dismissed dialog stays closed, with no browser errors.

## Findings (not fixed)

No outstanding code defects were identified within this revision's scope. No public interfaces or design boundaries were changed by review.

Linux-specific verification remains with the main session's target-device checks: this Windows run skips the Linux mount and POSIX-lock tests. Local WSL could not supply that environment: Ubuntu reports `ERROR_FILE_NOT_FOUND` for its missing `ext4.vhdx`; `qfli-terminal-test` reports `E_UNEXPECTED`. The reviewer did not change WSL configuration or perform router operations.

## Verification

- Lint/syntax: pass for the repository's configured checks: `node --check htdocs/luci-static/resources/view/sms-inbox.js` and `python -m compileall -q root/usr/lib/sms-inbox tools/build_ipk.py tools/fix_wwand_opkg.py tests`. No separate linter is configured.
- TypeCheck: not applicable; no TypeScript or configured static type-check command exists in this repository.
- Frontend behavior: `node tests/test_frontend.js` passes after the fix.
- Python integration: `python -m unittest discover -s tests -v` reports 42 tests, OK, with two Windows-only skips described above. This includes backend, package and compatibility regressions.
- Real Chromium: `node tests/ui-browser.js` reports **100 passed, 0 failed** after the fix. Covers 1440, 1024, 768, 390 and 360 px layouts, no plugin sidebars, horizontal filters, default full-width list, deep links/back/forward, read/star/copy/remove/retry actions, dirty SMTP fields, errors, focus recovery and closed-dialog polling.
- One intermediate browser run timed out performing a click after Escape; the subsequent complete run passed all 100 checks without additional changes. No deterministic remaining defect was established from that timeout.
- Visually inspected `artifacts/ui-tabs/desktop-inbox.png`, `mobile-inbox.png` and `desktop-smtp.png`: list and tabs use the main content width, mobile rows remain readable, and SMTP/settings/storage/history stay in the main flow.
- `git apply --check` accepts `compat/wwand-ucode-floor.patch` against the captured original upstream recipe under `artifacts/wwand-compat/source-patch-check`.
- Independently compared the actual original and corrected wwand IPKs: the original SHA256 matches `88a02b01fae1c730c036a85d2c76bbee6f0ccc8ad5d1508a6c3c1f2f09f2eea6`; corrected SHA256 is `ba0c6c155c9f9e92711a99c1c6ddfa30ef46d8af141501fd1f0b3e73f136fa8d`. `data.tar.gz` is byte-identical (SHA256 `8d888c04be66363dbf49f90acd9ec5ffb2d8bb0483e030ca2d2ba10af68ba1f3`). Every control member retains its mode, owner, group, type, link target and timestamp; lifecycle members retain identical bytes. The only control-content changes are version `r82` to `r82.1` and the intended ucode floor suffix.

## Compatibility review conclusion

No blocker found for the main session's cached-index repair and reviewed UI rollout. Cache application locks before reading installed status and lists, recognizes gzip by magic, restricts edits to the affected wwand Depends floor under the checked same-date snapshot, backs up outside active lists, verifies original bytes before replacement and rolls back already changed lists on a write failure. The genuine wwand dependency and earliest supported date remain intact.

The source patch affects opkg and preserves APK's original floor. Documentation accurately explains that a feed refresh can restore upstream metadata and that the cache repair does not change the remote package control archive. Main-session live no-action output, Linux locking, archive/config preservation and final r2 deployment evidence are separate rollout gates; no successful deployment is inferred from local tests alone.

The frontend/backend spec files already describe the new tab layout, compatibility boundary and useful detail-close focus. No additional spec change was necessary for this local regression fix. No commit, publication or router mutation was performed by the reviewer.

## Follow-up: actual LuCI DOM compatibility and text rendering

The main session's live screenshots exposed literal `null` nodes that the earlier preview hid. Captured `artifacts/device-tabs-compat/native-dom.json` confirms the target's E/create/append contract: primitive array entries stringify, including null/undefined, while scalar strings go through `innerHTML`. This also revealed that dynamic scalar strings were unsafe despite the previous preview's passing text-safety checks.

Fixed `sms-inbox.js`: construct optional summary tags, detail warnings and form hints without null entries; pass dynamic SMS bodies, senders, modem labels, dates, delivery errors, SMTP history/errors, feedback, labels/hints and fallback-copy text as text arrays. Legitimate SMS text `null`, markup and entities are preserved exactly.

Fixed `tools/ui-preview/runtime.js` to reproduce the captured native array/scalar branches. Updated `tests/test_frontend.js` to stringify primitive array entries and reject scalar markup explicitly rather than pretending to parse HTML. `tests/ui-browser.js` uses a real HTML parser and verifies both native branches, absent placeholders, retained optional content, literal `null`, dynamic text safety and exact fallback-copy contents. Red checks reproduced the original appended `null` and unsafe scalar SMS path before their fixes.

Final follow-up verification: both modified production/preview JS syntax checks pass; frontend behavior checks pass; Chromium reports **112 passed, 0 failed**. No remaining code issue was identified. No backend/config/device changes or repeated Python suite were needed. Main session owns rebuilding/reinstalling the corrected r2 and the final live DOM assertion; production/preview/test files are handed back without further edits.

The main session also reports successful target Linux compatibility tests (15/15, no skips) and the previously skipped mount guard, with logs in `artifacts/device-tabs-compat/linux-compat-tests.log` and `linux-mount-test.log`. It has updated the frontend spec with the native DOM contract and optional-child rule.
