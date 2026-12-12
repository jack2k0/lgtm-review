# K1 ranked family prefix

One test-only phase on main 53a6f865b97888021ada7e70c2c2f837ef18b8d3. Preserve the sampler, registration and every existing expectation. Use synthetic metadata only. No status change or real population.

1. In a separate temporary directory, copy only the sampler and its tests. Reverse the rank comparator in that disposable copy. Verify that the current suite misses the inversion. Stop if already protected.
2. Append a dedicated test to scripts/k1-sample.test.mjs. Independently calculate and pin the expected ordered IDs for three synthetic families of 400 prompts per layer using the preregistered seed, SHA-256 and canonical keys. Check the first whole families reaching 750 in A and the independently ranked C prefix with an explicit synthetic target. Check the C census order without a target. Preserve existing tests. No production edits or change to the actual choice for C.
3. Prove red against the same mutant, green on the original via node --test scripts/k1-sample.test.mjs. Save logs and the mutation procedure outside tracked files. Run pnpm install --frozen-lockfile and node scripts/gate.mjs --base main --plan context/changes/k1-ranked-prefix/plan.md --run-check before committing. Stage only explicit allowed paths. Orchestrator repeats verification and runs final gate with --merge. No integration.

```gate
allow: ^scripts/k1-sample\.test\.mjs$
allow: ^context/changes/k1-ranked-prefix/(change|plan)\.md$
labels: none
deps: no
schema: no
```
