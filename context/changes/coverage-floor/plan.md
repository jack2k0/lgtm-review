# Enforce per-file branch coverage in CI

One phase on `change/coverage-floor` in `../lgtm-review-coverage-floor`. Use the [repository verification and review steps](../../../REVIEW.md). Record the actual base SHA. Planning snapshot is 012d1d6.

High · CI only · gpt-6.2-sol medium. Extend only the coverage job and add a dependency-free Node script and node:test tests. Leave pnpm check, other jobs, workflow permissions, pins and existing reports intact.

1. Generate fresh Vitest json-summary reports in both existing coverage runs alongside the default reporters. Verify the actual report paths and keys locally. Preserve artifact upload on threshold failure.
2. Read packages/{core,cli}/coverage/coverage-summary.json. Resolve file keys against the checkout and require exactly one entry per target. Core targets are src/analyze.ts, src/parse.ts, src/shell-edits.ts and src/redact.ts. CLI target is src/security.ts. Never accept a namesake, aggregate or rounded percentage. For each file require safe integer counts, total > 0, 0 ≤ covered ≤ total and covered × 10 ≥ total × 9.
3. Test 9/10 passing, 899/1000 failing despite a high average, missing file/report, malformed JSON, ambiguous target, zero total and invalid counts using temporary synthetic reports. Show a failing test before the implementation. Print relative path and counts on failure. Exit nonzero on any failure.
4. Run `node --test scripts/coverage-floor.test.mjs`, both existing pnpm coverage commands with the same reporter flags as CI, then `node scripts/coverage-floor.mjs` locally and in the coverage job. Record all five ratios. If baseline is below target, report the gap for a separate test change. Keep thresholds and existing assertions intact.

```gate
allow: ^\.github/workflows/ci\.yml$
allow: ^scripts/coverage-floor(\.test)?\.mjs$
allow: ^context/changes/coverage-floor/
deps: no
schema: no
```
