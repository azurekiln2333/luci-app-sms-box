# Native LuCI SMS view

## 1. Scope / Trigger

Applies to `htdocs/luci-static/resources/view/sms-inbox.js` and scoped CSS in `sms-inbox/style.css`. No build framework or external assets are needed.

## 2. Signatures

The view extends LuCI `view`, uses `rpc.declare` for object `luci.sms`, and registers a five-second `poll` callback. RPC method definitions must agree with backend `cli.METHODS` and the task design.

Local browser preview: `node tools/ui-preview/server.js [--port 8765] [--scenario default]`. The scenario is selected by `?scenario=default|few|empty|error` in the printed URL. `node tests/ui-browser.js [--headed]` drives the real view/CSS and resolves Playwright through `PLAYWRIGHT_MODULE`, installed modules, or the existing local reference checkout.

## 3. Contracts

- Replies have ok; ok:false/error is a business failure even when HTTP/RPC transport succeeds.
- Optional update fields must be omitted: a read mutation must never implicitly alter starred.
- All SMS sender/body/error values render as DOM text with `E(tag, attrs, [value])` or `document.createTextNode(value)`. The target LuCI treats a scalar third argument as HTML; never pass untrusted text through that branch. Preview/browser tests must parse scalar HTML like the actual target rather than silently treating it as text.
- Build optional E child arrays without null/undefined entries. The target firmware's native LuCI array append stringifies these entries; preview/mock helpers must reproduce that behavior so missing badges and hints cannot appear as literal placeholders. Preserve legitimate SMS text such as `null`.
- Source is explicit SM/ME. Empty, error, loading, partial and historical states remain distinct.
- Public settings contain smtp_password_set, never smtp_password. Leave blank to preserve the saved secret. SMTP defaults are mail.smtp2go.com:443 tls.
- Polling must preserve loaded pagination, selection and unsaved form fields; stale query replies cannot replace newer results. Settings edited during a pending save must remain dirty or editing must be disabled until response.
- Keep CSS under `.sms-app`; desktop and mobile layouts use the same application data.
- Keep one LuCI menu entry at `admin/services/sms-inbox`. The view has one horizontal Dr.COM-style top tab strip in order SMS list, send SMS, mail forwarding. The empty fragment opens the list; `#inbox`, `#send` and `#smtp` select the matching panel and browser back/forward must keep the selected state in sync.
- No plugin sidebar, permanent detail column or SMTP aside is allowed. Default content is the full-width message list with horizontal category/source filter tags, search and pagination. Counts and service/storage state stay compact; do not restore a console brand rail, breadcrumb shell or oversized metric cards.
- Message details open only on request in a dialog/disclosure. Native dialog close/Escape restores the current message row, or the focusable list when marking read/removing/filtering has removed that row. Clear row references even when the list becomes empty; polling must preserve selection without reopening a closed detail or moving focus. Settings and recent deliveries occupy the main page flow.
- All three tabs use roving `tabindex` with Arrow, Home and End activation. Only the selected tab has `tabIndex=0`; update `aria-selected` and panel visibility together.
- Compose uses separate refs/state from SMTP. `luci.sms.modems {}` provides only safe id/label/ready choices; `luci.sms.send_sms {modem,number,text}` uses the write ACL. Refreshing, polling and tab switches preserve draft fields and results. Preserve an unavailable selected module rather than silently switching a user's draft to another SIM; auto-selection is allowed only before a user choice.
- Destination accepts one optional leading `+` and 1–20 ASCII digits. Body must be nonblank valid Unicode, reject NUL/unpaired surrogates, and allow at most 1,000 code points. Count with `Array.from(text).length` so emoji agrees with Python. Preserve the exact submitted body. wwand segments long texts; explain possible per-segment charging without implementing another PDU encoder.
- Lock draft editing, module refresh and repeat submissions while sending. Failure retains the draft. Confirmed success clears the submitted body and retains the destination; explain module acceptance is not recipient delivery. A partial reply displays confirmed `sent`; transport failure, timeout or invalid send reply displays an unknown outcome. Native LuCI HTTP can expire before the backend's bounded send; never silently retry or claim nothing was sent.
- Preserve gray surfaces and blue actions. Small muted and status text must reach 4.5:1 on its actual background. Use separate `--sms-success-text`, `--sms-warning-text` and `--sms-danger-text` tokens instead of making accent/icon colors darker.
- Preview fixtures belong only under `tools/ui-preview`; they never enter the IPK or production view. Keep the preview's synthetic-data notice visible.
- LuCI object-style `rpc.declare` parameters project only keys present in the argument object. The actual router runtime was checked during the redesign; defaults in the declaration do not populate omitted read/starred fields.

## 4. Validation & Error Matrix

| Condition | UI behavior |
|---|---|
| RPC business failure | show actionable error, do not show success |
| interval or subject prefix input | max300 seconds and100 characters, matching backend |
| SMTP test after unsaved changes | save first; only send with successfully saved values |
| source partial | 等待完整短信, warning |
| historical archived SMS | 历史归档, quiet |
| inactive inbox/send/SMTP tab | tabindex -1; arrow navigation activates and focuses it |
| fragment deep link or browser history | selected top tab, URL and visible panel agree; unsaved fields survive |
| category/source filter tag | update selected/pressed state and list; retain the other filter dimensions |
| narrow viewport | no horizontal page overflow; detail returns to list |
| long desktop SMTP form | every field and save/test action remains reachable through main scrolling |
| Selected compose module disappears | retain selection/draft, disable send, allow refresh/manual recovery |
| Send pending / repeated click | disable editing and actions; issue one send RPC |
| Send fails / only some parts accepted / HTTP timeout | retain draft; show failed/partial/unknown result without retry |
| Confirmed send success | clear submitted body, retain destination, distinguish acceptance from delivery |

## 5. Good / Base / Bad Cases

- Good: newer search response wins; five-second polls retain dirty SMTP fields.
- Base: eleven real archived messages and an empty delivery history render from actual APIs.
- Good compose: module disappears while drafting; keep the selected ID and text, disable sending until recovery or explicit replacement.
- Bad: sample messages in production, rendering body HTML, resetting loaded older pages, or claiming a newer unsaved recipient was persisted.

## 6. Required Tests

Run `node --check htdocs/luci-static/resources/view/sms-inbox.js` and `node tests/test_frontend.js`. Tests exercise text safety, defaults, optional update payloads, tabs, polling/dirty state, stale search and SMTP error feedback. Real browser desktop/mobile visual review remains separate; a DOM mock is not screenshot evidence.

Run `node tests/ui-browser.js` for actual Chromium interactions, keyboard tab order, DOM text safety, empty/error states, compose/SMTP results and screenshots in `artifacts/ui-send/`. Preserve prior task evidence under `artifacts/ui-tabs/` and `artifacts/device-tabs-compat/`. Assert there is no plugin sidebar at desktop, intermediate or phone widths, the list uses the content width, tags work together, history/deep links select the right top tab, and details start closed. Inspect rendered desktop/mobile screenshots after visual changes. A passing overflow measurement alone does not prove visual quality.
Use controlled send fixtures for pending/success/failure/partial/unknown and no-retry regressions, Unicode limits, safe module/error text, draft survival, selection recovery and three-tab keyboard/history behavior. Live verification may fill a synthetic draft, refresh module choices and invoke deliberately invalid inputs, but must not send real SMS or test mail.

## 7. Wrong vs Correct

Wrong: `update({id, read:true, starred:false})` for every selection, or use a default200-row refresh after loading250 rows.

Correct: send only `{id,read:true}` and refresh/preserve every loaded page without losing older data or scroll position.

Wrong: repopulate compose inputs on every five-second poll or select a different SIM when the chosen module disappears.

Correct: keep independent compose state and a visible unavailable selection; require explicit user selection before changing an existing draft's module.
