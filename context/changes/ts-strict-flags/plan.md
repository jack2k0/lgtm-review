# Enable noUncheckedIndexedAccess and exactOptionalPropertyTypes

On `change/ts-strict-flags` in `../lgtm-review-ts-strict-flags`. Follow [AGENTS.md](../../../AGENTS.md) and the [review steps](../../../REVIEW.md). Planning snapshot c268125.

Tier follows the files touched (High when `analyze`, `redact`, `parse` … change) · 2 reviewers.

With both flags, `tsc --noEmit` on c268125 reports 20 errors in core, 37 in cli, 13 in web (70). One phase per package, in that order; each phase adds the flags to that package's `tsconfig.json`, the last phase moves them to `tsconfig.base.json` and removes the per-package copies.

## Rules

- Type-only changes. Runtime behaviour must not change: no new early returns, defaults or throws in src unless the index is provably in range, and then prefer restructuring (`for … of`, destructuring with a check) over `!`.
- `!` is allowed only with a one-line comment saying why the value exists. In tests, `!` or `expect(x).toBeDefined()` is fine.
- `exactOptionalPropertyTypes`: prefer omitting the key over widening a type to `| undefined`. Do not touch `packages/core/src/schema.ts` (`schema: no`); if a schema type blocks you, stop and report.
- Phase report: error count before/after for the package, and `git diff --stat`.

```gate
allow: ^tsconfig\.base\.json$
allow: ^packages/[^/]+/tsconfig\.json$
allow: ^packages/[^/]+/src/
allow: ^context/changes/ts-strict-flags/
deps: no
schema: no
```
