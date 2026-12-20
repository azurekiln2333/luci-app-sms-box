# SMS compose integration

## Behavior boundary

The current application reads SMS and forwards them through SMTP but has no outgoing cellular-SMS API or compose panel. The missing behavior belongs in the existing ModemClient/Application/rpcd boundary and the single LuCI view. Add the third top tab in order inbox/send/smtp; keep the existing route, default inbox and both old fragments. New fragment: #send.

## Public RPC contracts

- luci.sms.modems, no arguments, read ACL. Response: {ok:true,modems:[{id:string,label:string,ready:boolean}]}. Return only safe selection metadata from a fresh wwand status; do not leak SIM identifiers or private configuration.
- luci.sms.send_sms, write ACL, arguments {modem:string,number:string,text:string}. Validate all values before any send; check the chosen modem against fresh status and transport readiness. Invoke wwand.modem_sms_send with exactly those three fields via an argument-list subprocess, with a bounded send timeout.
- Success: {ok:true,parts:positive_integer,refs:array,message:string}. This means wwand accepted the segments; do not claim delivery to the recipient.
- Failure: {ok:false,error:string,message:string,sent?:nonnegative_integer,uncertain?:boolean}. Preserve confirmed partial count. Timeout, failed transport or invalid replies after dispatch have an uncertain outcome; never silently retry. Validation/readiness failure must not invoke send. Do not echo raw private message text or shell arguments into errors/logs.
- Preserve read/list ModemClient.call semantics. If sharing a new raw request helper, keep the original errors/timeout arguments intact and prove read contracts with regression tests. A sending-specific method may handle raw business errors so the sent count is not discarded by generic read-error conversion.
- CLI METHODS, LuCI rpc.declare signatures and ACL entries must agree exactly. Do not add the SMS send method to read permissions.
- Destination is one optional leading `+` followed by 1–20 ASCII digits. Body is nonblank valid Unicode of at most 1,000 code points; reject NUL and unpaired surrogates before modem access, preserve valid whitespace exactly. The selected module is rechecked fresh. The sending adapter uses a 120-second ubus timeout and a 123-second process ceiling; frontend transport may expire sooner and must report an unknown outcome.

## Frontend

Use the current scoped panel/field/button styles: module selector and destination, a full-width multiline body, character count, brief multipart note, send button and accessible result area. Data is genuine; mock fixtures stay in tools/ui-preview only. Render dynamic content as explicit text arrays/nodes under the captured target LuCI DOM contract.

Use separate compose refs/state from SMTP fields. Switching tabs/polling must preserve every draft field and result. Fetch safe module choices through the new read RPC; preserve a chosen available module and avoid silently switching a draft to a different SIM if that module disappears. Auto-select the sole/first ready module only before the user has made a selection. Missing/unready choices disable send and offer refresh/recovery feedback.

Editing the destination/body also fixes the currently selected module for that draft; an initially automatic choice must not silently switch SIMs once a draft exists.

While sending, prevent repeated submissions and disable draft editing. Handle business failures explicitly, retain the failed draft and show confirmed partial/unknown information. On confirmed success, clear the submitted message body and keep its destination; do not write outgoing content into the incoming archive/SMTP queue. Long text is segmented by wwand, with a 1,000-code-point application limit; do not implement a second PDU encoder.

## Ownership and rollout

- Backend implementer owns core.py, cli.py, root/usr/share/rpcd/acl.d/luci-app-sms-inbox.json and backend regressions.
- Frontend implementer owns the production view/CSS, preview/runtime/fixtures and frontend/browser tests.
- Main owns task/docs/specs, release r3/package tests and actual router backup/deployment/read-only verification.
- Checker owns final independent integrated review and local fixes after implementers hand off.

Do not rewrite network/SIM/SMTP settings, remove the wwand dependency, change collection/dedup behavior or add a new persistent queue. Test the adapter with controlled mocks and the live page/read/invalid-input interfaces without sending a real SMS. Back up current r2 files/config/DB before deploying r3. A real chargeable transmission is outside automated testing until the user supplies a destination and body.
