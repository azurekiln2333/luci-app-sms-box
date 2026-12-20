# Review: SMS console UI redesign

Reviewer: `w2M:p4` (review/documentation worker)
Scope reviewed: `htdocs/luci-static/resources/view/sms-inbox.js`,
`htdocs/luci-static/resources/sms-inbox/style.css`, `tools/ui-preview/*`,
`tests/ui-browser.js`, `tests/test_frontend.js`, package payload, and the
read-only reference `D:/My2KProjects/cnb2api-panel/web/src/{styles.css,App.vue}`.

File versions at final review (all other workers had stopped editing):

| File | Bytes | mtime |
|---|---|---|
| `htdocs/luci-static/resources/view/sms-inbox.js` | 38983 | 2026-10-26 01:10:04 |
| `htdocs/luci-static/resources/sms-inbox/style.css` | 50520 | 2026-10-26 01:57:37 |
| `tests/ui-browser.js` | 24857 | 2026-10-26 02:00:00 |
| `tools/ui-preview/{server,runtime,fixtures}.js`, `index.html` | 4182 / 6439 / 8552 / 1944 | 01:02 and earlier |
| `tests/test_frontend.js` | 12315 | unchanged since 2026-10-25 01:28 |

## Verdict

**Clean — ready for handoff.**

The redesign meets the reference-console design language, keeps the native
LuCI/RPC behavior contracts, and is verified by real-browser rendering at
desktop and mobile widths. Every behavior, accessibility, responsive and
package check passes. All three findings raised during review are now resolved
(contrast fixed by the CSS owner; the two documented flags fixed; the optional
`update` wire contract proven against the router's own `rpc.js`).

## Commands run (and results)

```powershell
node --check htdocs/luci-static/resources/view/sms-inbox.js          # pass
node --check tools/ui-preview/{server,runtime,fixtures}.js           # pass
node --check tests/ui-browser.js                                     # pass
node tests/test_frontend.js                                          # pass
python -m unittest discover -s tests -v                              # 27 tests, OK (1 skipped: Linux mount inspection)
node tests/ui-browser.js                                             # 54 passed, 0 failed (after contrast fix)
node .trellis/tasks/10-26-sms-console-redesign/review-probe.js       # 36 passed, 0 failed (after contrast fix)
node .trellis/tasks/10-26-sms-console-redesign/verify-device-rpc.cjs # 2 assertions passed (device rpc.js)
python tools/build_ipk.py --output-dir <temp>                        # pass, reproducible SHA256
```

Logs: `artifacts/ui-redesign-review.log` (browser driver),
`artifacts/ui-redesign-review-probe.log` (reviewer probe).
Screenshots: `artifacts/ui-redesign/*.png` (desktop/mobile inbox, detail,
SMTP, SMTP error, empty, error).

Rendering note: the screenshots and every claim below come from a real
headless Chromium session driven through Playwright against the **real** view
JS + CSS served by `tools/ui-preview/server.js` with synthetic fixtures. No
screenshot claim here is inferred from a DOM mock.

## Findings — all resolved

### 1. RESOLVED — small muted/status text failed WCAG AA contrast

Found by this reviewer, fixed by the CSS owner, re-measured and now passing.
Measured from computed styles in the real browser (desktop 1440×900 and mobile
390×844, identical results). WCAG AA needs 4.5:1 for this text size.

| Element | Selector | Before | After | Needs |
|---|---|---|---|---|
| muted body/hint text | `.sms-list-count`, `.sms-stat-caption`, `.sms-field-hint` | 3.63:1 | **5.32:1** | 4.5:1 |
| success chip | `.sms-status-success` | 3.16:1 | **4.97:1** | 4.5:1 |
| warning chip | `.sms-status-warning` | 3.20:1 | **5.67:1** | 4.5:1 |
| danger chip | `.sms-status-danger` | 3.72:1 | **5.47:1** | 4.5:1 |

Root cause was the design tokens in
`htdocs/luci-static/resources/sms-inbox/style.css`, which mirrored the
reference console exactly (`--muted: #7d8798` etc. in
`cnb2api-panel/web/src/styles.css:34,41,43,45`) — the low contrast was
inherited, not invented here.

Fix applied (text tokens only, reference surfaces untouched):

- `--sms-muted: #616c7d` (`style.css:20`, was `#7d8798`).
- New text-only tokens `--sms-success-text: #15795a` (`:33`),
  `--sms-warning-text: #855b13` (`:34`), `--sms-danger-text: #b33737` (`:35`),
  now used for chip/label text at `style.css:379-381` and the other text
  uses (`:334,343,823,963,979,1155,1189,1239,1240`).
- The reference accent tokens (`--sms-green/amber/red`) are retained for
  non-text uses — status dots (`style.css:384-386`) and borders — where the
  3:1 UI-component threshold applies and is met.

Re-measured: `review-probe.js` reports **36 passed, 0 failed**, including all
ten contrast checks at both widths. Other text was already passing
(`.sms-stat-top` 5.98:1, `.sms-message-sender` 14.21:1, `.sms-nav-item`
13.32:1, body text 14.21:1).

### 2. RESOLVED — documented preview flags did not match the CLI

Was cosmetic doc/impl drift; both sides are now consistent:

- `tools/ui-preview/server.js:12` no longer advertises `--open`; it documents
  `node tools/ui-preview/server.js --scenario empty`, matching the parsed
  flags `--port` and `--scenario` (`server.js:115-116`). The scenario actually
  rendered comes from the `?scenario=` query string; `--scenario` only
  chooses the printed link, which the README states.
- `tests/ui-browser.js:57` now honours `--headed`
  (`headless: !process.argv.includes('--headed')`), matching its usage note at
  `tests/ui-browser.js:14`.

README documents `--port`, `?scenario=` and `--headed`, and no longer mentions
`--open`.

### 3. RESOLVED — optional `update` fields proven not default-filled, on-device

Contract (`.trellis/spec/frontend/sms-inbox.md`): a read mutation must never
implicitly alter `starred`. Proven end to end rather than assumed:

1. **View call-sites** send only the changed field —
   `view/sms-inbox.js:263` `{ read: true }`, `:254`/`:272` `{ starred: ... }`,
   `:273` `{ read: !m.read }`.
2. **LuCI `declare()`** copies only keys present in the argument object. This
   was checked against the **router's own** `rpc.js`, fetched from
   `http://10.0.0.1/luci-static/resources/rpc.js` into
   `device-rpc.js.txt`. Its object-style branch reads:

   ```js
   }else if(typeof(options.params)==='object'){const argObj=args[0];
     if(argObj&&typeof(argObj)==='object'){for(let key in options.params)
       if(key in argObj)
         params[key]=argObj[key];}
   ```

   (`device-rpc.js.txt`, lines 21–23.) Declared values are an
   argument-name/type schema, **not** defaults: a key missing from `argObj`
   never enters the payload.
3. **Backend** applies only keys present —
   `root/usr/lib/sms-inbox/core.py:728`
   `if key in arguments`.

`verify-device-rpc.cjs` loads that exact device module and asserts the
serialized wire payloads: `update({id, read:true})` → `{id, read:true}` and
`update({id, starred:false})` → `{id, starred:false}`. **2 assertions passed.**

```powershell
node .trellis/tasks/10-26-sms-console-redesign/verify-device-rpc.cjs
# Actual router rpc.js: read/starred wire payloads omit unchanged fields (2 assertions passed).
```

Because the evidence is the deployed router's own `rpc.js` (not only upstream
master), no deployed-version caveat remains and no code change is needed. The
`params: { id: '', read: true, starred: true }` declaration at
`view/sms-inbox.js:11` is correct as written; if a future `luci-base` ever
changed to fill declared defaults, the defensive alternative is
`params: ['id', 'read', 'starred']`.

## Verified good (no action)

- **Reference fit.** Pale `#f8f9fb` canvas, white surface cards, `#f2f4f7`
  rail, `#3169df` primary, restrained `#e9edf2` borders, 12px radii, compact
  4-up metric cards, breadcrumb topbar, sidebar nav with a left inset active
  bar, and a two-column list/detail inbox. Screenshots
  `desktop-inbox.png`, `desktop-smtp.png` match the reference language; the
  sage-green editorial hero from the previous design is gone.
- **Text safety.** No `innerHTML`/`outerHTML`/`insertAdjacentHTML`/
  `document.write`/`eval` in the view. SMS body is DOM text; the
  `<script>alert("sms")</script>` fixture renders as literal text and the
  list contains zero `<script>` elements (browser check).
  `.sms-message-body` keeps `dir="auto"` (RTL SMS) and
  `white-space: pre-wrap`; a 400-char unbroken token plus Hebrew text does not
  overflow the page.
- **RPC / secret invariants.** Public settings expose only
  `smtp_password_set`; the password input starts empty and blank submit is
  sent as `''` without inventing a secret; a replacement typed during a
  pending save is not erased (`view/sms-inbox.js:444`). Defaults are
  `mail.smtp2go.com:443` + `tls`. `test_smtp` saves first and aborts if the
  form went dirty meanwhile.
- **Polling / dirty / pagination races.** 5 s `poll.add`; polling does not
  overwrite unsaved form fields; `messageToken` guards stale search replies;
  refresh re-fetches every loaded page (200-row API cap) so 250 loaded rows
  survive a poll and the load-more offset follows the retained rows. All
  covered by `tests/test_frontend.js` and re-exercised in the browser.
- **Accessibility beyond contrast.** Roving tabindex on the tablist,
  Arrow/Home/End navigation, `aria-selected`, `aria-controls`; 2px
  `:focus-visible` outline confirmed on real controls; every icon-only button
  has an accessible name; headings start at `h2` with no skipped levels;
  `prefers-reduced-motion` disables transitions.
- **Responsive.** Rail becomes a horizontal top nav at 768px; inbox stacks to
  a single column with a stacked detail view and 返回列表 back control at
  390px; no horizontal page overflow at 1440, 1024, 768, 390, 360.
- **Fixed-height shell.** The console shell has a bounded height and
  `.sms-console-main` scrolls internally, so the long SMTP form (including
  保存设置) stays reachable rather than being clipped.
- **Package regression.** `python tools/build_ipk.py --output-dir <temp>`
  succeeds with a reproducible SHA256, and the payload contains the
  redesigned `./www/luci-static/resources/view/sms-inbox.js` and
  `./www/luci-static/resources/sms-inbox/style.css` alongside the 8 runtime
  files (10 total). `tests/test_package.py` passes; `tools/` and `tests/` are
  correctly excluded from the package.

## Historical note (transient, resolved)

During the session the browser driver failed twice while it was still being
written (`ReferenceError: initial is not defined`, then a detached-element
click), and one earlier run reported `FAIL inbox: clearing search restores
results`. Those were defects in `tests/ui-browser.js` (Node-scope variables
leaking into `waitForFunction`, and comparing against a debounced re-render
before it fired), not in the view. The final `tests/ui-browser.js` waits on a
render counter and passes 54/54; the current run is the authoritative result.

## Artifacts produced by this review

- `.trellis/tasks/10-26-sms-console-redesign/review.md` (this file)
- `.trellis/tasks/10-26-sms-console-redesign/review-probe.js` — reusable
  reviewer probe (contrast, internal scroll reachability, focus ring,
  `dir=auto`, hostile text, reduced motion, heading/name semantics).
  Final: 36 passed / 0 failed.
  Run: `node .trellis/tasks/10-26-sms-console-redesign/review-probe.js`
- `.trellis/tasks/10-26-sms-console-redesign/device-rpc.js.txt` and
  `verify-device-rpc.cjs` — the router's own `rpc.js` plus the module-level
  wire-payload assertions (2/2) that close finding 3.
- Coordinator evidence referenced by this review: main browser driver 54/54,
  extra UI actions 7/7, probe 36/36.
- `artifacts/ui-redesign-review.log`, `artifacts/ui-redesign-review-probe.log`
- `README.md` — "界面预览与浏览器检查" section (preview server, `?scenario=`
  states, Playwright resolution, `--headed`).

## Reviewer-ownership note

No production JS/CSS, preview tooling or test files were modified by this
reviewer. All three findings were fixed by their owners (the contrast tokens
by the CSS worker; the flag drift by the coordinator) and re-verified here.
The final `tests/ui-browser.js` was run against the post-fix CSS and reports
54 passed, 0 failed.
