# S-49 gate integrity implementation plan

## Outcome and starting point

The gate reports freshly executed check evidence, protects unapproved golden and assertion changes, and assigns High review to the files that control those guarantees. GitHub runs the gate on PRs and pushes to main, and publishing uses immutable action revisions. Sources are roadmap S-49 and its R15/R20 extensions, plus the November 17 and December 1 reviews.

- `turbo.json` at the starting revision has no global dependencies. Root `pnpm check` already executes ESLint and both Node script-test suites directly. The smoke and perf tasks already disable caching. The CLI build reads `scripts/copy-web.mjs`.
- `scripts/gate.mjs` uses fixed read-only Git invocations, already gates `pnpm-workspace.yaml` through `DEP_RE`, and already scans test/spec files across JS and TS. Workspace YAML only becomes High on a dependency-approved run. Golden patterns are already enforced when a gate block exists.
- `removedLines` preserves old line numbers and handles test tables and same-test moves, but its recognised continuation lines are test-table rows rather than assertion expressions. `run` still treats missing golden approval as EYES and executes `GATE_CHECK_CMD` as a shell command.
- ESLint already blocks static and literal dynamic Node imports in browser-safe sources and named `exec`/`execSync` imports in Node code. CI already runs full `pnpm check` separately and release already fetches full history. The gate job is PR-only and accepts every exit 2. The release workflow has three mutable action references.

Keep a phase-specific implementation brief and worktree for each phase. Phase 1 starts on the dedicated `change/gate-integrity` worktree. The gate block at the end covers the cumulative change. Product code, manifests, labels, existing fixtures, goldens, and the Story schema are outside the plan.

## Phase 1: Fresh check evidence

Scope includes `turbo.json`, `scripts/gate.mjs`, `packages/cli/src/gate.test.ts`, and this change's context directory.

**`turbo.json` and `scripts/gate.mjs`.** Include `tsconfig.base.json` and `scripts/**` in Turbo's global hash, including CLI web copying. Gate `--run-check` runs the fixed `pnpm check` invocation with cache reads disabled for both Turbo invocations. Verify the installed Turbo observes the chosen environment flag. Remove the undocumented shell command override. Label the actual check and uncached run in the evidence block, while preserving exit-failure and last-five-lines behavior.

**`packages/cli/src/gate.test.ts`.** Replace the override-based subprocess setup with a disposable executable named `pnpm` whose fixed fixture verifies the argument list, uncached flag, bounded output and non-zero status handling. Preserve the existing result assertions. Add a case with a harmless legacy variable value to establish that it no longer selects the command.

### Verification

- Run the CLI gate Vitest file and prove its Phase 1 regression fails with the previous gate.
- Compare Turbo dry-run task hashes before and after independent temporary edits to `tsconfig.base.json` and `scripts/copy-web.mjs`. Warm the cache and confirm gate `--run-check` executes the affected tasks again.
- Run `pnpm check` and the local gate with `--run-check`. Quote the literal final output and full gate block. Hold the worktree for review.

## Phase 2: Gate decisions and lint boundaries

Scope includes `scripts/gate.mjs`, `scripts/gate.test.mjs`, `packages/cli/src/gate.test.ts`, `eslint.config.mjs`, and this change's context directory.

Phase 2 covers tiering, multiline assertion accounting, lint boundaries, and the owner-approved golden rule. A changed golden requires a nonblank goldens pattern in the supplied gate block, and every changed golden path must match.

**`scripts/gate.mjs`.** Add exact High matches for `packages/cli/src/{cli,http,open}.ts`, `packages/core/src/diff.ts`, `packages/cli/tsup.config.ts`, root `pnpm-workspace.yaml`, `turbo.json`, and `eslint.config.mjs`, and the new `scripts/gate-ci.mjs` enforcement entry point. Scope the High patterns to these real paths. Keep matching golden approvals valid and hard-fail any changed golden with no usable approval.

**`scripts/gate.mjs`, `scripts/gate.test.mjs`, and `packages/cli/src/gate.test.ts`.** Extend the existing old/new test analysis to detect substantive changes in multi-line `expect(...)` expressions and chained matcher arguments, including insertions inside an existing assertion. Keep old file-and-line evidence and existing single-line, table, and parse-fallback behavior. Use balanced argument boundaries so normal code nearby stays out of the finding. Preserve allowances for formatting and intact assertions moved within the same test, while reporting changed assertions even if the affected argument line also appears elsewhere. Cover object and scalar arguments, nested calls, matcher arguments, multiple assertions in one test, addition-only files, and unrelated statement edits. Add golden no-block, no-pattern, wrong-pattern and approved cases and positive/near-miss tier cases.

**`eslint.config.mjs` and `scripts/gate.test.mjs`.** Reject literal `shell: true` in the scoped production command code and namespace imports from either spelling of `child_process` in Node code. Reject `process.getBuiltinModule` access in browser-safe core/web, including a literal bracket key. Preserve the current allowed Node directories and test exceptions. Exercise the effective config against harmless snippet text at real path classes and verify the fixed-argument APIs still lint. Preserve existing restrictions when extending `no-restricted-syntax`.

### Verification

- Run `node --test scripts/gate.test.mjs`, the CLI gate Vitest file, and `node scripts/gate.mjs --tiers`. Each new bug regression fails on the previous implementation.
- Exercise ESLint on all changed rule cases and representative allowed paths. Run `pnpm check` and the local gate before committing.

## Phase 3: Push and PR enforcement

Scope includes `.github/workflows/{ci,release}.yml`, `scripts/{gate-ci,gate.test}.mjs`, `REVIEW.md`, and this change's context directory.

**`.github/workflows/ci.yml`, new `scripts/gate-ci.mjs`, and `scripts/gate.test.mjs`.** Model PRs with the event's base and the tested merge commit. Resolve the plan from a validated `change/<slug>` branch name and invoke the gate with fixed arguments. For pushes to main, inspect the event's before-to-after first-parent ranges so the same push can contain multiple merge commits, direct commits, and later archival. Gate each parent-to-commit delta using the committed active or uniquely matching dated archive plan at that revision. Use the existing merge subject's change ID for reviewed phase merges and an explicit, validated plan reference for other commits that change files outside Low-tier documentation and context, including ordinary merges. Fail visibly for missing comparison boundaries or invalid plan references. Give each main push its own workflow concurrency group so later pushes cannot replace its range check. Preserve per-ref cancellation for PRs and master pushes. Keep event data out of shell program text and keep the job read-only. Add history tests for a multi-merge push, a later archive move, direct and ordinary merge plan references, plan-free docs, malformed or missing boundaries, hard failure and unacknowledged EYES. Check the workflow's concurrency configuration.

**`scripts/gate-ci.mjs` and `REVIEW.md`.** Use strict PR gate status. On main pushes, allow an EYES result only when the reviewed merge commit's existing Gate evidence names the same advisory and details and carries the owner's recorded explanation. A hard failure always fails. Record that policy, the new High paths, the planned-golden requirement, and the exact push evidence format in REVIEW.md. Keep the existing local exit codes and owner High review. Test approved and mismatched advisories, including more than one advisory and a FAIL alongside EYES. Use the same evidence comparison for the S-49 expected test change.

### Inactive CI gate checkpoint

The proposed runner is `node scripts/gate-ci.mjs`, which uses GitHub's event file, event name, and checked-out commit SHA. Proposed activation uses the existing gate job's full-depth checkout on pull requests and pushes to `refs/heads/main`, then calls the runner directly. The current workflow and REVIEW.md still define the active rules. Owner approval of the exit-2 policy and review process is pending.

PRs use the exact event parents of the tested merge commit. A `change/<slug>` branch selects its committed plan. Pushes compare every commit to its first parent from event before to event after, including intermediate merges and archive moves. A standard local merge subject selects its change plan. A direct commit changing files beyond Low-tier documentation and context must select a plan with `Gate-Plan: <slug>`. Archived plans must match a single dated archive at the commit being checked. Historical direct commits without such references can fail replay under this rule. Review the first rollout range before activation, or use an owner-approved prospective cutoff.

A nonzero PR gate status would fail the job. A push hard failure would fail without an exception. To clear a push advisory, a two-parent merge must retain the reviewed branch tree and carry the exact Gate advisory text and details for its parent pair, a successful recorded check and passing review, and a nonempty `EYES explained <advisory-name>: <reason>` line after the Gate block for each advisory. The existing `EYES explained: <reason>` form covers a single advisory. Incomplete evidence or truncated detail would keep the push gate nonzero. The owner's push remains the approval required by REVIEW.md.

**`.github/workflows/release.yml`.** Replace the existing checkout, pnpm setup, and Node setup tags with the full verified upstream commit SHAs for those major versions. Record a version comment beside each pin. Resolve and verify the pins against the official action repositories at implementation. Preserve the trigger, permissions, history depth, version guard, and publish command.

Verified the upstream major tag targets on 2026-12-02.

- `actions/checkout@v7` resolves to `3d3c42e5aac5ba805825da76410c181273ba90b1`. [Upstream tag](https://github.com/actions/checkout/releases/tag/v7), [upstream commit](https://github.com/actions/checkout/commit/3d3c42e5aac5ba805825da76410c181273ba90b1).
- `pnpm/action-setup@v6` resolves to `73e46992e05b19abd31f2f3c20e0e7370d762115`. [Upstream tag](https://github.com/pnpm/action-setup/releases/tag/v6), [upstream commit](https://github.com/pnpm/action-setup/commit/73e46992e05b19abd31f2f3c20e0e7370d762115).
- `actions/setup-node@v7` resolves to `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`. [Upstream tag](https://github.com/actions/setup-node/releases/tag/v7), [upstream commit](https://github.com/actions/setup-node/commit/8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce).

### Verification

- Exercise the workflow runner against synthetic Git history. Verify the PR base, first-parent push ranges, historical plan resolution, missing input failure, and exact advisory acknowledgement. Validate workflow YAML using the available workflow tooling.
- Run `pnpm check` and the local gate before committing. Run the clean merge gate with two reviewers and cross-verification after the ledger is committed.
- Check the release pins against official upstream tag commits and review the current origin/main-to-main range before the owner's first push with the new gate.
- Verify push and PR statuses after authorized publication. The automatic gate is independent of the existing full project check in CI.

## Owner decisions and rollout

- The owner approved the R15 correction to the two legacy no-plan golden assertions. A missing gate block now requires exit 1 and FAIL goldens. The original matching and wrong-pattern assertions remain part of the regression suite. CI advisory policy approval is a separate decision.
- Confirm the CI advisory policy before implementation. Strict PR status means a currently valid `deps: yes` change still needs an explicit owner-reviewed integration path. The proposed path is the existing local High merge and recorded EYES explanation. The current unpushed main history contains one recorded exit 2, `bdef8e9`. Its merge body has the Gate block and an `EYES explained:` line for the same three import changes. Verify the complete rollout range with the new implementation before relying on historical receipts. If needed, use an explicit prospective cutoff for the first owner push so existing unpushed history is handled visibly with an owner-reviewed boundary.
- The owner reviews the High gate and CI policy before pushing. The release pin evidence is recorded in Phase 3.

```gate
allow: ^scripts/(gate(\.test)?|gate-ci)\.mjs$
allow: ^packages/cli/src/gate\.test\.ts$
allow: ^(turbo\.json|eslint\.config\.mjs|REVIEW\.md)$
allow: ^\.github/workflows/(ci|release)\.yml$
allow: ^context/(changes|archive)/gate-integrity/
labels: none
deps: no
schema: no
```

## References

- [Roadmap S-49](../../foundation/roadmap.md)
- [November 17 review](../../../docs/review-2026-11-17.md)
- [December 1 review](../../../docs/review-2026-12-01.md)
- [Review process](../../../REVIEW.md)

## Progress

### Phase 1: Fresh check evidence

#### Automated

- [x] 1.1 Hash shared Turbo inputs — 09cef35
- [x] 1.2 Execute and verify the fixed uncached check — 09cef35
- [x] 1.3 Verify the full check and phase gate — 09cef35

### Phase 2: Gate decisions and lint boundaries

#### Automated

- [x] 2.1 Enforce High tiers and golden approvals
- [x] 2.2 Detect multi-line expectation changes
- [x] 2.3 Enforce lint boundaries and verify the phase gate

### Phase 3: Push and PR enforcement

#### Automated

- [x] 3.1 Gate PR and push ranges with explicit advisory handling — c6f83a1
- [x] 3.2 Pin release actions and verify the phase gate — c6f83a1

#### Manual

- [ ] 3.3 Verify rollout range and CI results
