# Synthetic validation of K1 confusion counts

One Medium phase on b76f739fb25beb73af7cf7ba5d13557be90b1ea6. Use scripts/k1-counts.mjs as an internal pure function and scripts/k1-counts.test.mjs via node --test. No executable reading sessions, labels or CLI output. No change to sampler, protocol, preregistration, protected expectations, CI, application, package or release. No external I/O. Only synthetic cases for this phase.

1. Before coding, write the tests for raw counts on already aligned observations. Show the missing support on the base, and the 3/4 versus 1/3 counterexample to averaging precision in a complete census (A has 1 correct assigned checked and 5 correct non-green, C has 2 false assigned checked). Use literal reference matrices, not expected values computed by production code. Save the evidence outside tracked code.
2. Count only explicitly supplied categories after a future independent preparer has locked labels and linked outcomes. Require one unique opaque local key per row, layer A or C, a reference in the four Status values or explicit unresolved, and a prediction in the four values or explicit missing. Accept an explicitly designated extra prediction separately. Reject duplicate keys (including across strata), invalid or contradictory categories and input missing required fields with a constant error. No silent defaults, foreign matching, deduplication guesses, or identity in output/errors. Document this internal API and its limits briefly in the module.
3. Return only aggregate raw counts for A, C and pooled observed B, with fixed order checked, unchecked, failing, no-changes. Rows reference, columns prediction. Count matched resolved pairs once in the 4 by 4, track missing, extra and unresolved margins separately (including overlap of unresolved and missing), and preserve all assigned checked including unresolved and extra. Distinguish true, confirmed false and unconfirmed assigned checked. Test invariants, diagonal, every cell, empty, missing, unresolved and extras, all-assigned accounting and invalid input privacy. Never treat zero assigned checked as perfect. Use no per-prompt output, ratios, estimator, cutoff or decision. The pooled B table is a sample count only. Frame weighting, confidence bounds and acceptance require the separately frozen analysis protocol and human labels.
4. pnpm install --frozen-lockfile, then node --test scripts/k1-counts.test.mjs scripts/k1-sample.test.mjs and git diff --check. Before every commit node scripts/gate.mjs --base main --plan context/changes/k1-confusion-counts/plan.md --run-check. Stage only scoped files. Orchestrator repeats verification and requests independent Medium review, ledger and final --merge readiness. No integration.

```gate
allow: ^scripts/k1-counts(\.test)?\.mjs$
allow: ^context/changes/k1-confusion-counts/(change|plan|reviews/findings)\.md$
labels: none
deps: no
schema: no
```
