# Execution and verification

1. Python backend: disk/mount checks, SQLite archive, guarded modem collection, persistent SMTP outbox, configuration validation/masking, RPC CLI and daemon; meaningful tests for deduplication, restarts, multipart, retry and actual controlled SMTP delivery.
2. Parallel frontend: polished Chinese native LuCI inbox and SMTP tab with scoped responsive CSS and shared RPC contract.
3. Integrate rpcd wrapper, ACL/menu, procd, config defaults, OpenWrt Makefile, README and deployment tool.
4. Install packaged Python on router, back up existing touched files and deploy; verify actual SM/ME archive, RPC, service and persistence across daemon restarts.
5. Controlled SMTP test and mail.smtp2go.com:443 TLS handshake. Real recipient delivery requires user account credentials.
6. Desktop/mobile browser review, focused quality review, record exact evidence and limitations.
7. Packaging follow-up: add a standard-library IPK builder for the existing script-only payload, with metadata and lifecycle scripts shared from Makefile. Generate an all-architecture artifact and checksum; validate its archive layout and permissions locally, then use actual router opkg for a no-action dependency check and isolated-root install/reinstall/remove. No application behavior changes or SDK toolchain work is required for this artifact.

Checks: `python -m unittest discover -s tests -v`; Python compilation; Node JS syntax; router ubus luci.sms methods, procd heartbeat, SQLite integrity/count/restart checks; browser tab/interaction checks.

Do not commit credentials/SMS/backups. Do not reboot router merely for testing; inspect real mount and restart only new daemon.
