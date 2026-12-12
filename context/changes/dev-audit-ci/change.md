---
change_id: dev-audit-ci
title: Resolve development dependency advisories for CI
status: impl_reviewed
created: 2026-12-10
updated: 2026-12-11
archived_at: null
---

## Notes

S-59 tracks the audit and CI evidence for KPIs 13–14 in the [quality roadmap](../../foundation/roadmap.md).

## Audit evidence

A fresh registry audit of the `1bd3f22` baseline reproduced one critical, three high and two moderate findings through the ESLint development dependency tree. Both the full audit and the high-severity CI command exited 1 on that baseline. The baseline hosted audit failed on Linux Node 22 and 24. [Baseline CI run](https://github.com/jack2k0/lgtm-review/actions/runs/46979718620)

- `cross-spawn` advisories [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh), and [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f).
- `minimatch` advisories [GHSA-cf2h-pxjq-68xw](https://github.com/advisories/GHSA-cf2h-pxjq-68xw), [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4), and [GHSA-hqmv-qgp3-jx75](https://github.com/advisories/GHSA-hqmv-qgp3-jx75).

On 11 December, `pnpm install --frozen-lockfile` completed with pinned pnpm 11.2.2. `pnpm why -r` confirmed `cross-spawn` 7.1.2 and `minimatch` 11.0.12. `pnpm why -r --prod cross-spawn minimatch picomatch` exited 0 with no dependency paths.

`pnpm audit --json` and `pnpm audit --prod --json` each exited 0 with zero findings at every severity, with both ignore entries for the withdrawn `picomatch` advisory removed. [Advisory withdrawal](https://github.com/advisories/GHSA-fc5q-39xc-vjpf)

The CI command `pnpm audit --audit-level=high` exited 0 and printed `No known vulnerabilities found`.

## Project verification

The fresh project check passed. The phase gates against `main` and `1bd3f22` both returned exit 2 for the same planned dependency advisory covering `pnpm-workspace.yaml` and `pnpm-lock.yaml`. Two consecutive green hosted runs remain to be verified after owner publication.
