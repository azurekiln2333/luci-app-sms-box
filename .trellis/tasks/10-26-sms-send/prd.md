# SMS sending page

## Goal

Add a real SMS sending page to the existing flat LuCI application, as requested by the user after the inbox/SMTP redesign. Continue the established one-route top-tab design with no plugin sidebar.

## Confirmed facts

- Existing route: admin/services/sms-inbox; default inbox and SMTP fragments already work.
- Existing backend is Python stdlib through rpcd object luci.sms; wwand is already installed and running.
- Read-only device ubus introspection confirms modem_sms_send takes modem, number and text (all strings).
- Device source snapshots are in research/device-sms.uc, device-sms_pdu.uc and device-ubus.uc. They contain upstream code only, not user configuration or messages.

## Requirements

- Add a Send SMS top tab with modem selection, one destination number, message body and a clear send action/result.
- Connect to the actual existing wwand service through the plugin backend and normal LuCI write ACL.
- Validate input, handle unavailable modems/errors/timeouts truthfully, prevent repeated clicks while a request is pending, and keep a failed draft.
- Preserve draft while polling or switching tabs, the default inbox, existing mail settings, archive and current no-sidebar layout.
- Preserve native LuCI text-safety and optional-child contracts established by the prior live deployment.

## Acceptance criteria

- The third top tab works at desktop/mobile widths and with keyboard/history/deep links.
- Validated requests reach the real modem adapter with exactly the intended fields; invalid inputs never invoke sending.
- A modem-accepted result is distinguished from recipient delivery; failures do not show success or silently retry a chargeable send.
- Mock/controlled tests cover success, failure, duplicate clicks, retained draft and exact RPC/ACL contracts.
- Built package and live page can be verified without sending a real SMS; actual transmission needs a user-provided destination and body.

## Scope

Single-recipient immediate text SMS, modem selection and a result on the compose page. No bulk/scheduled sending, sent-message database, new sidebar/menu route, modem firmware upgrade or automated real SMS transmission. User request authorizes the implementation and continuation; follow the session preference to proceed without routine process reconfirmations.

## Technical constraints

The installed wwand sends GSM7/UCS2 multipart messages and returns confirmed part count/references, or an error with an optional sent-part count. Transport timeouts can leave the result unknown; do not automatically retry. Validation accepts one optional-plus digit-only number (1–20 digits) and nonblank valid Unicode text up to 1,000 code points. Preserve the original body including whitespace. The UI must keep drafts on failure and polling/tab changes, disable submission and editing during a pending request, and clear the submitted body after confirmed success while keeping the destination.
