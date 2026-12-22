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
4. The lockfile diff may contain only the override block, the four updated packages, references to them in importers and snapshots (including `vite` peer suffixes, with unchanged parent versions), and dependencies that the new versions themselves require. List every other resolution change in the report; an unrelated one is a reason to stop.

Out of scope: major upgrades, `ignore` entries for advisories, CI workflow changes, source code.

## Acceptance

- `pnpm audit` and `pnpm audit --audit-level=high` both print `No known vulnerabilities found` and exit 0, and `pnpm-workspace.yaml` has no audit ignore keys.
- `pnpm why -r vite parse5 semver` shows `vite` 6.x (at least 6.4.6), `parse5` 8.x (at least 8.1.1) and two separate `semver` versions: 6.x (at least 6.3.2) under `@babel/*` and 7.x (at least 7.8.6) under `@typescript-eslint/typescript-estree` and `make-dir`.
- `pnpm install --frozen-lockfile` succeeds.
- `pnpm why -r --prod vite parse5 semver` shows no production path.
- `pnpm check` passes. The report quotes the `smoke ok: tarball … 7 entries` line, because the script logs the count without asserting it.

```gate
allow: ^pnpm-(workspace\.yaml|lock\.yaml)$
allow: ^context/changes/dev-audit-dec/
deps: yes
schema: no
```
