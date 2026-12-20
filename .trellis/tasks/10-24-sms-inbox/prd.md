# SMS inbox, disk archive and SMTP forwarding

## Goal

Build and deploy a polished LuCI SMS inbox using wwand modemtools APIs, durable local disk storage and background SMTP forwarding.

## Requirements

- Native Chinese LuCI inbox using existing wwand Modem Tools SMS APIs, scanning SIM (SM) and modem (ME) serially. Router testing found 11 messages in ME and zero in SM.
- Persist messages, read/star state, deduplication and delivery queue to SQLite on real local disk, default /mnt/sda4/sms-inbox/inbox.sqlite3. Never fall back to tmpfs or an unmounted disk directory.
- Refined responsive UI: searchable inbox, storage filter, detail panel, read/star actions, archive removal, sync and source indicators.
- Independent SMTP tab: saved settings, enable control, test mail, queue and history. Default mail.smtp2go.com, port 443, implicit TLS; configurable STARTTLS.
- Procd background collection and forwarding independent of browser, bounded network calls and persistent retries. Guard missing modem transport because existing wwand can crash on an absent AT channel.
- Mask SMTP credentials from read APIs and logs; blank password preserves saved password. Never automatically delete source SMS.
- Deploy and verify on the supplied router. Package layout, tests and deployment instructions must be included. Do not commit credentials or SMS bodies.
- Produce a downloadable, architecture-independent IPK and checksum. Verify real opkg parsing/dependencies and installation, upgrade configuration preservation, and removal in an isolated device root.

## Acceptance Criteria

- [ ] Actual SMS appear in LuCI and disk archive; repeated scans and daemon restarts preserve count, read state and deduplication.
- [ ] Missing disk/modem errors are visible; collection recovers automatically.
- [x] SMTP supports direct TLS on 443 and STARTTLS; verify server handshake when reachable.
- [x] Controlled SMTP integration verifies actual delivery, retry and acknowledgment. Real account delivery is tested only if credentials are supplied.
- [ ] Desktop/mobile inbox and SMTP tab work in browser; unit/integration tests and on-device rpcd/procd checks pass.
- [x] Installable IPK artifact and SHA-256 checksum exist, with device opkg lifecycle verification.

## Notes

- User explicitly instructed to proceed immediately after reviewing scope, overriding further workflow permission gates.
- Existing cellular network configuration and Modem Tools pages remain intact. SMS sending and automatic modem deletion are outside scope.
- Final deployment and all22 on-device backend tests passed. Real disk archive, deduplication/restart persistence, authenticated HTTP/RPC and TLS443 are verified; see evidence.md. Rendered desktop/mobile acceptance remains open because no browser is available. No external mailbox receipt is claimed without account configuration.
