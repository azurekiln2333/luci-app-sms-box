# Revision implementation and verification

1. [x] Read user revision, existing safety contracts and Dr.COM reference. Reproduce the exact dependency bug on the router.
2. [x] Reuse the existing task and record new requirements, design and exclusive ownership.
3. [x] Implement the flat top-tab UI, filter tags and on-demand detail. Update meaningful frontend/browser checks.
4. [x] Implement guarded index/IPK repair, regression tests and upstream source patch. Generate and verify corrected wwand artifact.
5. [x] Review integrated code, run relevant checks and inspect actual desktop/mobile screenshots.
6. [x] Back up and repair only the affected device index; prove normal dependency resolution without bypass flags.
7. [x] Build SMS 1.0.0-r2, simulate installation, deploy the reviewed UI/package with preserved config/archive, and verify live resources/service/data.
8. [x] Update specs, README and task evidence; report remaining upstream-feed limitation accurately. Do not commit or publish upstream.

Rollback: restore exact backed-up index bytes and previous UI/package files. Do not delete SMS/config or alter modem/network settings. Do not remove the wwand dependency. An opkg return code of zero is insufficient if stderr still contains unresolved dependencies.
