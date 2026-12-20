# SMS archive and forwarding contracts

## 1. Scope / Trigger

Applies to `root/usr/lib/sms-inbox/`, rpcd integration and deployment. Changes cross modem, disk, RPC and SMTP boundaries. Python uses only standard-library runtime modules.
Also applies to the architecture-independent package builder in `tools/build_ipk.py` and its Makefile metadata/lifecycle blocks.

## 2. Signatures

- `cli.py list` emits rpcd signatures. `cli.py call METHOD` consumes one stdin JSON object and emits one JSON response.
- Object `luci.sms`: status, messages, get_settings, save_settings, update, remove, sync, test_smtp, retry, modems, send_sms. Exact payloads are in the task design and implemented by `Application.dispatch` / `cli.METHODS`.
- `modems {}` returns `{ok:true,modems:[{id,label,ready}]}` from fresh wwand status; it belongs to the read ACL. `send_sms {modem,number,text}` belongs only to the write ACL and calls `wwand.modem_sms_send` with those exact fields. Both dispatch branches precede configuration/archive access.
- `Archive.import_store(modem_id, modem, storage, messages, settings)` imports atomically. `claim_delivery()` returns one leased item; `finish_delivery()` acknowledges only the matching lease token.
- SQLite tables: messages, meta, history. Migration adds columns by inspecting `PRAGMA table_info`; preserve old rows and dedup identities.
- `python tools/build_ipk.py` produces `artifacts/luci-app-sms-inbox_1.0.0-r3_all.ipk` and `.ipk.sha256`. Name, version, dependencies, conffiles and lifecycle scripts come from Makefile; SDK and standalone packages must use the same version. Release builds use an explicit current SOURCE_DATE_EPOCH so updated static assets have a newer modification date.
- `python3 /usr/lib/sms-inbox/opkg_compat.py --apply` applies the guarded wwand feed-index repair; omitting `--apply` previews changes. Host entrypoint: `python tools/fix_wwand_opkg.py`. See `docs/wwand-opkg-compat.md` for exact artifact-generation and rollback commands.

## 3. Contracts

- Default database: `/mnt/sda4/sms-inbox/inbox.sqlite3`; verify persistent mount before mkdir. No implicit RAM/root fallback for absent `/mnt` media.
- Config `/etc/sms-inbox/config.json`, mode 0600, directory 0700. Optional test overrides: SMS_INBOX_CONFIG and SMS_INBOX_RUNTIME. SSH secrets are never repo defaults.
- Default SMTP mail.smtp2go.com, port443, `smtp_security=tls` means SMTP_SSL with verified default SSL context. `starttls` means SMTP + mandatory STARTTLS. Never downgrade to plaintext.
- Read settings omit smtp_password and expose smtp_password_set; blank password preserves it. Explicit clear_password removes it.
- Outgoing SMS accepts one destination matching `\+?[0-9]{1,20}`, a nonblank valid Unicode body of at most 1,000 code points and a selected module ID. Reject NUL and unpaired surrogates before any modem status/send call. Preserve the original valid body, including whitespace. Readiness is rechecked against fresh wwand status before dispatch. Module choices expose only id/label/ready, never SIM/device identifiers or configuration.
- `ModemClient.send_sms` has a separate response boundary from the unchanged read-oriented `call()`. Use an argument-list subprocess with a 120-second ubus timeout and 123-second process ceiling. Do not retry chargeable sends, log the recipient/body or propagate raw subprocess diagnostics. wwand performs the actual GSM7/UCS2 multipart encoding; no duplicate encoder or outgoing archive/SMTP queue is added.
- Confirmed sending success is `{ok:true,parts:positive_integer,refs:array,message:string}` and means module acceptance, never recipient delivery. Business failure is `{ok:false,error:"sms_send_failed",message:string,sent?:nonnegative_integer}`. Failed transport, timeout (including nested AT/QMI timeout detail) or invalid post-dispatch reply returns `sms_send_unknown` and `uncertain:true`; retain any confirmed `sent` count. AT success may omit individual references, so refs need not have the same length as parts.
- Identity includes modem/SIM/storage/sender/service-centre timestamp/text; slot index alone is not identity. Multipart fallback requires bounded service-centre time proximity as well as reference, source and slot overlap.
- Initial historical import is not emailed by default. Partial SMS are not delivered. Local removal retains a dedup tombstone and does not delete source SMS.
- Queue acknowledgment means SMTP accepted DATA; ambiguous disconnects may be retried. Partial recipient failures retry only refused addresses. No exactly-once SMTP claim.
- `DaemonRunner` collects on the main loop and invokes `deliver_once(batch=1)` on an independent delivery thread. SMTP timeouts must not delay modem scans. Shutdown sets the shared stop event, joins the worker for a bounded interval, and leaves any unfinished sending lease durable for recovery.
- Collector and delivery share one Application heartbeat: an instance RLock covers read/merge/atomic-write. After `mark_stopped()`, late worker updates cannot mark the service running again. Concurrent archive startup serializes read-before-ALTER schema migration in a SQLite write transaction.
- The IPK is a gzip/tar container containing `debian-binary` (`2.0\n`), `control.tar.gz` and `data.tar.gz`. Payload maps root/ to / and htdocs/ to /www; numeric ownership is root, private config directory0700/file0600, init/rpcd executables0755. Exclude bytecode caches and reject active SMTP defaults. Deterministic archive metadata and SOURCE_DATE_EPOCH allow reproducible bytes.
- Package lifecycle scripts must respect IPKG_INSTROOT during offline installation/removal. Conffile registration preserves modified SMTP settings on upgrade; removal stops/disables the live service and never deletes the external archive. Private user configuration and real SMS are never package inputs.
- Keep the genuine `wwand` dependency. In opkg, `2026.01.16~85922056-r2` is lower than the bare date `2026.01.16`; an opkg-specific minimum date floor must include the tilde (`2026.01.16~`). Repair only wwand's affected metadata under a compatible installed runtime, retain the minimum date and every other dependency, and leave APK semantics unchanged.
- Cached opkg lists can be gzip data without a `.gz` extension. Detect by magic, preserve unrelated decompressed bytes, respect opkg's POSIX record lock, back up outside the lists directory and replace atomically. Never rewrite the installed package database or call the repair from collection or a global opkg wrapper. A feed refresh can restore the upstream defect; ship the source patch and reapply command without claiming a remote change.
- A corrected third-party IPK must have verified original provenance and a distinguishable local revision. Preserve its data archive bytes and lifecycle scripts; alter only the intended version/dependency control fields. Do not upgrade the running modem service merely to deploy the SMS view.

## 4. Validation & Error Matrix

| Condition | Contract |
|---|---|
| Missing/volatile/read-only disk | storage_unavailable; no archive directory created |
| Absent modem AT channel | skip SMS call, report modem_offline, retain archive |
| interval outside3..300 / port outside1..65535 | invalid_settings; retain previous settings |
| Header newline / invalid mailbox | invalid_settings |
| SMTP auth failure | generic credential-safe error; durable failed delivery |
| Invalid SMS destination/body/module argument | invalid_arguments; no status lookup or SMS dispatch |
| Selected module missing / not ready | invalid_modem / modem_offline; no SMS dispatch |
| Modem rejects a later SMS part | sms_send_failed; preserve confirmed sent count and draft |
| SMS transport timeout / malformed post-dispatch reply | sms_send_unknown, uncertain:true; no automatic retry |
| Disk absent during config save | settings can still save; queue creation waits for daemon disk recovery |
| Source reused slot/ref on different date | distinct logical SMS, never overwrite old incomplete archive |
| Build input contains SMTP password or enabled SMTP defaults | refuse to build package |
| Isolated-root opkg install/reinstall/remove | operate only under that root; preserve modified config and external archive |
| wwand bare-date floor rejects same-date ucode snapshot | guarded metadata repair includes that snapshot; earlier dates remain rejected |
| concurrent opkg lock or repair write failure | fail without partially replacing the active index; retain a restorable backup |
| opkg returns zero with unresolved dependency stderr | verification fails; exit status alone is insufficient |

## 5. Good / Base / Bad Cases

- Good: scan SM then ME, normalize, transact, deliver only complete queued data.
- Base: no new messages yields stable total; SMTP disabled continues local archive.
- Good sending: validate, recheck the chosen module, send exactly once, preserve whitespace and confirmed part counts. Sending remains available when archive/SMTP configuration cannot be loaded.
- Bad: using list position as an ID, interpreting a failed list as empty success, forwarding an incomplete message, or logging SMTP credentials.

## 6. Required Tests

`python -m unittest discover -s tests -v`: archive dedup/restart, read/star, tombstones, multipart time/reference reuse, missing disk and modem, config masking, actual controlled SMTP DATA, partial-recipient retry, and blocked SMTP versus collection cadence. Run on Linux device too so mount checks execute. On-device native rpcd, authenticated HTTP RPC and real disk checks complement isolated tests.
Package tests verify nested archive structure, metadata/dependencies, ownership/modes, conffiles/lifecycle guards, cache filtering, checksum and reproducibility. Actual target opkg must accept the artifact and pass isolated-root install, modified-config reinstall and removal without altering the live service.
Compatibility regressions verify the tilde floor and older-date rejection, compressed/plain index handling, unrelated-record preservation, dry-run/idempotence/backups/lock behavior, and exact third-party payload/lifecycle preservation. After repair, a real device `opkg --noaction` installation must contain no unresolved dependency output; preserve the modem PID, configuration hash and archived rows.
Sending regressions use controlled subprocess replies: exact RPC/ACL shape, safe/fresh module choices, invalid input/readiness without sending, Unicode/code-point limits, preserved body, accepted/partial/unknown outcomes and credential-safe errors. Never send a real SMS as an automated test; target verification exercises reads and invalid inputs only until the user supplies an authorized destination and body.

## 7. Wrong vs Correct

Wrong: call SMS for an ABSENT modem or write `/mnt/sda4/...` before verifying its mount.

Correct: check readiness immediately before each store, validate mount in Archive, preserve existing archived data on an API error, and retry after recovery. Upstream wwand can still race teardown between status/list; collection must surface/recover from the error.

Wrong: remove `wwand` from the SMS package, use `--force-depends`, or change the reported ucode version to suppress the compatibility error.

Correct: fix the opkg-specific floor in wwand metadata and its source recipe, retain the existing runtime, and verify normal dependency resolution.

Wrong: retry `modem_sms_send` after a transport timeout, or convert its reply through the read helper and discard `sent`.

Correct: return an uncertain outcome with any confirmed partial count; let the user verify receipt before deciding to resend.
