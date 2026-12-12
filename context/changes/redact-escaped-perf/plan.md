# Skip provably unnecessary scans

One phase on b76f739fb25beb73af7cf7ba5d13557be90b1ea6. CI 48975318755 attempt 1 is the red baseline. Record the outcome of the diagnostic rerun separately. Use the existing protected performance regression without changing its inputs, timings, limits or expectations.

1. Profile the exact 1 MB escaped-lines input and a varied synthetic corpus. Compare candidate and original in alternating order with identical runtime and check result bytes and replacement counts. Keep timing evidence outside tracked code.
2. In packages/core/src/redact.ts add only measured, conservative prefilters to the token pass loop and redactNextLine. Generate the token prefilter from all existing literal gates using correct regex escaping. Preserve ordering, the original matchers and their literal checks. The line prefilter must accept every suffix accepted by the current rule including CRLF, tabs and both empty quote forms. If unsure, run the full rule. No new cache, secret retention, changes to other scanners, decoding, status, schema, CI, dependencies or policy.
3. Add focused parity tests in packages/core/src/redact.test.ts without changing existing tests. Exercise escaped and unescaped mixed lines, gate literals including punctuation, empty quotes and line-ending boundaries, ordinary text preservation, counts and idempotence. Compare against original on a broad deterministic synthetic corpus including near misses and token families. Stop on any behavioural mismatch. Run targeted functional tests, unchanged perf test in its assigned slot and the full gate before every commit. Stage only scoped files.
4. pnpm install --frozen-lockfile then node scripts/gate.mjs --base main --plan context/changes/redact-escaped-perf/plan.md --run-check. Orchestrator repeats verification and arranges two independent High reviews, cross-checks, findings ledger and final --merge gate. No publication. No accuracy claims from runtime comparisons.

```gate
allow: ^packages/core/src/redact(\.test)?\.ts$
allow: ^context/changes/redact-escaped-perf/(change|plan|reviews/findings)\.md$
labels: none
deps: no
schema: no
```
