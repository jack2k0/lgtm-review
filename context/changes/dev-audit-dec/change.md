---
change_id: dev-audit-dec
title: Resolve the December development dependency advisories
status: impl_reviewed
created: 2026-12-22
updated: 2026-12-22
archived_at: null
---

## Notes

Baseline `e75f5de`: `pnpm audit` reports four development-only advisories: `vite` 6.4.5 (critical, GHSA-p4f5-76q4-ffq7), `parse5` 8.0.1 (high, GHSA-wp8c-jm64-5g84) and `semver` 7.8.5 and 6.3.1 (moderate, GHSA-rfgr-cjwv-66j6). The CI step `pnpm audit --audit-level=high` therefore fails.
