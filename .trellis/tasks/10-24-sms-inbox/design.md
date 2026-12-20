# Design and shared contract

Native LuCI JavaScript view and scoped CSS; rpcd exec object `luci.sms` invokes a Python standard-library backend. Python supplies SQLite transactions, Unicode email and verified TLS SMTP. The x86 router has sufficient disk/RAM; install its packaged Python runtime.

Paths: `htdocs/luci-static/resources/view/sms-inbox.js`, `htdocs/luci-static/resources/sms-inbox/style.css`; backend `root/usr/lib/sms-inbox/*.py`; rpcd wrapper, ACL, menu, procd init, private defaults in `root/`; tests in `tests/`; deployment in `tools/`.

Data: wwand modem status/readiness -> serial SM/ME -> normalization/deduplication -> transactional SQLite archive/outbox -> rpcd -> UI. Daemon polls every five seconds without a browser and delivers due mail. Identity includes SIM/modem, storage, sender, timestamp and payload; source slot indexes alone are not stable identity. Incomplete multipart messages must not be forwarded; completed parts update the logical message. Initial history imports without automatic email flood; forward_existing controls history forwarding.

Default database `/mnt/sda4/sms-inbox/inbox.sqlite3`. Verify containing persistent mount before creating directories; missing disk is an error. SQLite busy timeout and transactions coordinate daemon/RPC writes. Local soft deletion retains dedup evidence. Config `/etc/sms-inbox/config.json` (0600, directory 0700); runtime heartbeat/sync request `/var/run/sms-inbox/`. TLS uses ssl.create_default_context; port 443 uses SMTP_SSL and STARTTLS stays selectable. No user SMTP account exists yet, so use controlled delivery tests before claiming implementation verified.

## RPC contract

All replies have `ok`; failures contain `error` and human-readable `message`. Arrays remain arrays when empty.

- `status({})`: `{service:{running,last_scan,last_error,poll_interval},storage:{path,available,free_bytes,db_bytes},counts:{total,unread,starred,forwarded,pending,failed},modems:[{id,label,state,stores:{SM:{count,error},ME:{count,error}}}],smtp:{enabled,configured,last_success,last_error},history:[{id,sender,status,attempts,error,at}]}`.
- `messages({query,store,modem,filter,limit,offset})`: `{messages:[{id,modem,device,storage,sender,text,timestamp,received_at,read,starred,incomplete,parts,indexes,forward_status,forward_attempts,forward_error}],total}`. filter: all/unread/starred. store: empty/SM/ME.
- `get_settings({})`, `save_settings({settings:{...}})`: `{settings:{enabled,interval,data_dir,smtp_enabled,smtp_host,smtp_port,smtp_security,smtp_username,smtp_from,smtp_to,smtp_password_set,forward_existing,subject_prefix}}`. Blank smtp_password preserves saved password; clear_password explicitly removes it. Never return password.
- `update({id,read?,starred?})`, `remove({id})`: mutation result; removal is local soft delete only.
- `sync({})`: request daemon scan, acknowledge immediately.
- `test_smtp({})`: actual labeled test email using saved settings, success/error result.
- `retry({id})`: explicitly queue a complete message, including manually selected historical mail.

Frontend must use these exact methods. Poll status at five seconds without overwriting form edits. Render SMS content as text, never HTML.

## Boundary and rollback

All product files are new; network configuration and modem messages untouched. Deployment preserves settings/database, backs up replaced files. Stop/disable service and remove package files for rollback while retaining disk archive.
