# Revision design and ownership

## UI boundary

The behavior gap lives in `htdocs/luci-static/resources/view/sms-inbox.js` and its scoped stylesheet: the current view nests an outer rail, category rail and detail column. Replace that with one content page and Dr.COM-style horizontal top tabs. Retain `admin/services/sms-inbox` as the single LuCI menu entry; select the panel via a fragment on the same route. No new sidebar entries are necessary. The empty/default fragment opens the list.

The main list uses full width with All/Unread/Starred tags, source tags, search and pagination. Selection reveals detail on demand instead of reserving a side column. Forwarding form and delivery history occupy the main flow. Remove the decorative route card, breadcrumb/brand shell and oversized metric cards. Counts may appear in tags or a small status line. Preserve existing refs/state/RPC methods where useful; update tests for changed visual DOM rather than weakening behavior assertions.

Use native LuCI-like tab spacing and clear active underline/border, a neutral background and restrained blue actions. Scope all application CSS. Preserve keyboard tab semantics, filter pressed states, labels, focus visibility, safe text and mobile actions. Fragment changes/back navigation must agree with visible panel without losing unsaved fields.

## Compatibility boundary

The defect lives in wwand's generated minimum ucode version, not in the SMS dependency list. Retain `+wwand`. The opkg-specific minimum date needs a tilde suffix (`2026.01.16~`) to include same-date snapshot builds; leave APK behavior intact in the source patch. Do not accept an earlier date.

The repair tool supports dry-run/apply on cached package indexes, discovers the active lists directory, handles gzip by magic and modifies only the wwand record's pure-date ucode floor under an explicitly checked compatible installed snapshot. Preserve unmodified index contents and create a restorable backup before atomic replacement. Avoid lock conflicts with opkg. A feed update can restore upstream metadata: document how to reapply and ship the source fix rather than claiming the remote feed was changed.

Produce a corrected IPK from the current feed candidate with a distinguishable local revision. Preserve the data archive exactly, alter only the relevant control metadata, and keep lifecycle scripts/modes/ownership intact. Verify the downloaded original against its cached feed checksum. Supply checksums and clear provenance for both.

## Owners

- Native Trellis UI implementer: production JS/CSS and their frontend/preview/browser tests only.
- Native Trellis compatibility implementer: repair tool, compatibility tests, source patch, compatibility documentation and derived wwand artifacts only.
- Main session: task artifacts, README, Makefile release revision, actual router repair/deployment, spec updates, visual inspection and integration.
- Native Trellis checker: review the final integration and self-fix concrete mechanical/regression defects after implementers finish.

All agents share the same workspace. They must accommodate other edits and never revert another owner's work. No nested implement/check dispatch.

## Verification and rollout

Run focused frontend/browser and Python regressions. Inspect rendered desktop/mobile and intermediate-width screenshots. Build SMS version 1.0.0-r2, check archive contents, and run router no-action installation after the index repair. Back up router configuration/file state before deployment. Verify served UI hashes, SMS service/collector, archive integrity/count and unchanged settings. Keep the installed, working wwand/ucode runtime. The corrected wwand IPK is available for a future explicit modem-service upgrade.
