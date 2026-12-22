# Development dependency advisories, December 2026

`pnpm audit` on `e75f5de` reports one critical, one high and two moderate advisories, all through development dependencies. Patched releases exist within the current majors: `vite` 6.4.6, `parse5` 8.1.1, `semver` 7.8.6 and 6.3.2.

## Phase 1 — Override the vulnerable versions

1. Record the failing state: `pnpm audit` and `pnpm audit --audit-level=high` both exit 1 on the baseline.
2. In `pnpm-workspace.yaml`, extend `overrides`. Keep the two existing entries as they are. Each override stays within its major, and the two `semver` majors must stay separate:
   - `vite`: `^6.4.6`
   - `parse5`: `^8.1.1`
   - `semver@6`: `^6.3.2`
   - `semver@7`: `^7.8.6`
3. Regenerate `pnpm-lock.yaml` with the pinned pnpm (`packageManager` in the root `package.json`). Do not run `pnpm update`, and do not touch any `package.json`.
4. The lockfile diff may contain only these packages, the override block, and dependencies that the new versions themselves require. List every other resolution change in the report; an unrelated one is a reason to stop.

Out of scope: major upgrades, `ignore` entries for advisories, CI changes (row 9), source code.

## Acceptance

- `pnpm audit` prints `No known vulnerabilities found` and exits 0, with no ignored advisories.
- `pnpm install --frozen-lockfile` succeeds.
- `pnpm why -r --prod vite parse5 semver` shows no production path.
- `pnpm check` passes, and the packed tarball still has 7 entries.

```gate
allow: ^pnpm-(workspace\.yaml|lock\.yaml)$
allow: ^context/changes/dev-audit-dec/
deps: yes
schema: no
```
