# S-58 cleanup-v07 implementation plan

## Overview

Make pack smoke and synthetic demo work with an underscore in the temporary path, show a coherent result for a filtered check with no match, and refresh a running web app's token when a new fragment arrives. Resolve the display issues deferred from S-53 and S-46. The route-level Escape requirement conflicts with an existing test, so the five independent fixes can proceed while that item awaits disposition.

## Current state and decisions

- The six R16 call sites use a slash-and-dot-only encoder. Core already exports `projectDirFor(cwd, projectsDir)` through its built Node entry point. The npm pack smoke runs after the CLI build and its core dependency. The demo already requires a build.
- R21 already records a neutral check verdict in `analyze.ts`. The detail test at `analyze.test.ts:1960` requires `Run pnpm test -> no result`, `exitCode: null`, and `passed: null`. The action inherits the filter's error flag, so Steps and HTML export can also show “failed”. Treat the tolerated filter result as a completed action and keep the neutral check verdict.
- R22 token initialization resolves `#k=` only in `main.tsx`. `App.tsx` parses subsequent hashes as routes, and `LiveView.tsx` stops retrying after an initial 403. Token rotation must reset the routed view's request lifecycle.
- R22 Escape already works in the loaded `PlayView.tsx`, with a unit test at `play.test.tsx:131`. `ui-nav.test.tsx:73` mounts the route with a 404 and explicitly expects Escape to leave the Play hash intact. A route-wide handler would fail that expectation. AGENTS requires stopping at this conflict and reporting it with evidence. A deferred Escape phase records the exact behavior to revisit after an owner decision.
- The S-53 chain fixture at `analyze.test.ts:2045` asserts status only for `pnpm test || pnpm lint`. A status reason can describe the recorded shell outcome without asserting which check ran. Keep the existing distinction between alternative chains and sequential `&&` checks.
- The S-53 masked failure tests deliberately accept free-form positive counts, standard failure summaries, and count signals still legible after tail redaction. Scope the fix to recognizable passing-test reporter lines. Keep their earlier or later independent failure evidence.
- The export's existing `redactions` result counts export-time replacements and is consumed by the CLI. Keep that contract and report the count of explicit redaction markers shown in the HTML body separately in the banner, including markers applied in core.

## Phase 1 — Use core project discovery encoding in generated fixtures

**Files** `scripts/smoke-pack.mjs`, `scripts/build-demo.mjs`.

**Intent** Use the same project directory mapping for fixture writes and CLI reads.

**Contract** Use `projectDirFor` from `../packages/core/dist/node/index.js` at all five smoke sites and the demo site. Pass each specific synthetic projects root explicitly. Keep the existing filesystem, synthetic fixtures, CLI flags, and pack-content assertions. Include an underscore in the synthetic repository/run prefix so the existing smoke integration assertions exercise the case on ordinary `pnpm check` runs.

#### Automated verification

- The existing smoke assertions run against an underscored synthetic path and pass.
- `pnpm check` and `pnpm demo` pass with an underscore in the effective `TMPDIR`; verify the demo privacy-check line. Use a fresh private temp root, `TURBO_ENV_MODE=loose` for the targeted diagnostic run, and a writable throwaway `npm_config_cache` if sandboxed `npx` cannot use the default cache.
- Keep generated `docs/demo/index.html` out of this phase's commit. Run the demo in the phase worktree, check its success, and restore its pre-run bytes from a scratch copy if the export output changed.

**Baseline** With an underscored `TMPDIR`, `node scripts/build-demo.mjs` exits 1 with “no Claude Code sessions found”. With underscored `TMPDIR` and writable `npm_config_cache`, `node scripts/smoke-pack.mjs` passes tarball/version checks and then exits 1 with “smoke FAILED: --summary exited 1” and “no Claude Code sessions found”. The same synthetic cwd encodes to `-private-tmp-s58_tmp-sub` in the old script and `-private-tmp-s58-tmp-sub` in the CLI.

## Phase 2 — Show a neutral filtered check in Steps

**Files** `packages/core/src/analyze.ts`, `packages/core/src/analyze.test.ts`.

**Intent** Remove the contradictory failed action badge when the filter yielded no match and the check itself has no result.

**Contract** Use the existing neutral check outcome for recognized filter no-match exits, with an action that omits the failure badge. Keep verdict, check result fields, timing, phase, and fail-state tracking consistent with the normal no-result path. Only tolerate the filter's no-match condition. Keep a genuine failure signal, a filter error, a signal exit, a refused command, and an unrelated exit neutralization on their existing paths. Do not edit the existing no-result assertions or the Story contract.

#### Automated verification

- New detail regression for `pnpm test | grep FAIL` with exit 1 and empty output requires a neutral verdict and no failed action badge trigger.
- Companion synthetic tests exercise a matching failure signal, signal exit, and a non-filter failure without changing the existing assertions.
- PRE and POST status audit shows identical per-status counts and zero transitions.

## Phase 3 — Explain a conditional chain without naming unverified checks

**Files** `packages/core/src/analyze.ts`, `packages/core/src/analyze.test.ts`; `packages/core/src/check-patterns-classify.ts` and `packages/core/src/check-patterns.test.ts` if per-command presentation metadata is needed.

**Intent** A command such as `pnpm test || pnpm lint` on exit 0 does not establish that both checks passed. Describe the shell chain's outcome when no result can be attributed to an individual branch.

**Contract** Use the existing parsed top-level segment/short-circuit evidence, including pipeline boundaries, to identify alternative checks. Keep the raw command display, escape and redaction boundaries, status, scope and family attribution unchanged. For unmatched branch attribution, use neutral wording such as “Check command returned successfully after last edit (exit code not verified)” or “Check command failed (exit N)”. Preserve output evidence when present and preserve the existing `&&` labels and normal reason suffixes. A single check with a non-check fallback keeps its existing reason behavior.

#### Automated verification

- Add regressions for exit 0 and non-zero for `pnpm test || pnpm lint` that preserve statuses and require reasons without conjunctive attribution.
- Keep existing sequential `&&` label/reason tests and existing scope/family tests green.
- PRE and POST status audit shows identical per-status counts and zero transitions.

## Phase 4 — Distinguish passing test titles from masked failures

**Files** `packages/core/src/check-patterns.ts`, `packages/core/src/check-patterns.test.ts`, `packages/core/src/analyze.test.ts`.

**Intent** Status should follow recognized failure evidence when shell output masks the exit, and a passing test case title can contain the words `FAILED` or `2 failed`.

**Contract** Do not treat those two generic signal types as failure evidence on a structurally recognized passing test-result line. Cover examples such as a pytest case marked `PASSED` with the parameter `[FAILED]`, a Vitest pass marker before a title containing `2 failed`, and an explicit TAP pass. Keep genuine failure lines in all positions, standalone summaries, the tail and look-behind behavior, negative summary semantics, and redaction-before-display. Preserve those generic signals on other lines where a genuine failure is ambiguous.

#### Automated verification

- Add synthetic unit cases for false positives, matching real summaries, and separate genuine failure lines next to passing titles. Keep the existing positive-count tail and redaction tests green.
- Assert the command result does not falsely open a failing status from a passing title in a masked-exit analyzer test.
- Record aggregate PRE/POST status transitions. Permit a transition only when attributable to passing-title disambiguation, with the old and new categories and count stated.

## Phase 5 — Refresh a running web app's token

**Files** `packages/web/src/App.tsx`, `packages/web/src/main.tsx`, `packages/web/src/token.ts`, `packages/web/src/token.test.ts`, `packages/web/src/ui-nav.test.tsx`. Prefer the smallest subset.

**Intent** A new valid token fragment should reauthorize the current tab without a page reload or dependence on live polling retry timing.

**Contract** Reuse the same fragment validator, session-scoped storage, and history replacement at startup and on `hashchange`. Valid fragment tokens win over stored and in-memory values, and are stripped from the current history entry before route rendering. Follow startup's existing list-route behavior for a token-only fragment. Ordinary route hashes and malformed token fragments never clear the active in-memory token. When storage is blocked, the new token remains active in memory across subsequent navigation. A real token change restarts the routed request lifecycle with the new credential, without reusing stale data or conditional request state. Keep route history and Play's beat-hash behavior for ordinary navigation, browser API request authentication, and all server access contracts.

#### Automated verification

- Add a jsdom integration test with mock fetch that observes initial list 403, sets a second synthetic token via hashchange, and observes an immediate new authorized list request plus successful rendering. Assert the fragment is scrubbed, the stored value is updated, the page did not reload, and the token is not included in links.
- Add a storage-unavailable navigation case. Run `pnpm --filter @lgtm/web exec vitest run src/ui-nav.test.tsx src/token.test.ts src/play.test.tsx`.

**Baseline** The focused web command passed 27 tests across three files. Existing token tests cover helper precedence only. The new running-app test fails on the old bootstrap-only token flow.

## Phase 6 — Count visible redacted markers in HTML export

**Files** `packages/cli/src/export-html.ts`, `packages/cli/src/export-html.test.ts`.

**Intent** The export banner's redaction indicator should account for markers already present in core fields and new markers written by the exporter.

**Contract** Count rendered explicit `[redacted]` and `[redacted:<kind>]` markers in body text, including visible headings and each rendered occurrence in repeated prompt text. Leave title metadata, hidden or omitted input, and structural HTML out of the visible count. Label the number as redaction markers shown, so it does not claim that generic strings such as `~` prove any replacement. Preserve `ExportResult.redactions` and its existing six-replacement assertion. Keep all existing escaping, redaction, diff grouping and control-character handling.

#### Automated verification

- Add an export-renderer test with both an already redacted field and a renderer-redacted field, duplicate visible renderings, and an omitted field. Assert the exact banner marker count and the existing export-time replacement counter.
- Run `pnpm --filter lgtm-review exec vitest run src/export-html.test.ts`. The existing redaction/escaping corpus must also pass in `pnpm check`.

## Deferred requirement — Escape while Play is loading or has errored

**Candidate files after an explicit decision** `packages/web/src/App.tsx`, `packages/web/src/PlayView.tsx`, `packages/web/src/ui-nav.test.tsx`, `packages/web/src/play.test.tsx`.

- The literal R22 fix would add guarded Escape to the Play route while its map or play request is loading or failed. The destination is the same prompt map as the visible Back to map link. A loaded Play view already uses Escape for its Done behavior. A route-wide fix would need one owner for each keyboard event.
- The existing passing test “Play does not take the one-level-up handler” exercises the 404 state and requires the opposite outcome. Preserve that assertion and halt this requirement under AGENTS. The owner can accept loaded Play behavior as satisfying the item or explicitly supersede the 404 expectation before a separate phase proceeds.
- To verify the current user-visible behavior without altering the existing contract, add or run an independent loaded-route test, using successful synthetic map and play responses, that presses Escape and sees `#/session/s1/prompt/2/map`. Treat the pre-existing pure handler unit test as supporting evidence.

## Verification and review

- In each phase's worktree, start with `pnpm install --frozen-lockfile`, add unit or integration regression coverage that fails before the fix, run `pnpm check` and `node scripts/gate.mjs --base main --plan context/changes/cleanup-v07/plan.md` before committing. Quote the last check lines and the full gate block. Investigate exit 1 and explain each exit 2 item.
- Phases 2–4 touch High-tier status paths. The orchestrator runs `node scripts/audit/compare.mjs --cli <built-cli> --json` for the parent and phase result against the same eligible corpus and cutoff. Use the private aggregate transition comparison from prior status work if available, or compare paired prompts locally by session id and prompt uuid with only transition cells and counts printed. Keep temporary row-level data outside the workspace in private temporary storage, and remove it after comparison. Record corpus counts, variants and transition aggregates only in `context/changes/cleanup-v07/reviews/audit.md`.
- The highest tier is High. The gate allowlist below covers Phases 1–6. Extend it for the next active phase before beginning later work. Have two different-model reviewers cross-verify each Important finding, resolve every ledger item, then run the orchestrator and merge gates according to REVIEW.md. Keep the review and audit ledger files in the scoped change directory. The owner approved banner-only updates in the six HTML golden exports for Phase 6. Existing labels, other golden text, unrelated test expectations, schema and dependencies are outside the allowed edit surface.

```gate
allow: ^scripts/(smoke-pack|build-demo)\.mjs$
allow: ^packages/core/src/analyze(\.test)?\.ts$
allow: ^packages/core/src/check-patterns(\.test)?\.ts$
allow: ^packages/web/src/(App|main|ui-nav\.test)\.tsx$
allow: ^packages/web/src/token\.ts$
allow: ^packages/cli/src/export-html(\.test)?\.ts$
allow: ^packages/core/fixtures/sessions/__golden__/(failing-check|hints-test-edits|steps-mixed)(\.nodiffs)?\.export\.html$
allow: ^context/changes/cleanup-v07/(change\.md|plan\.md|reviews/(audit|findings|impl-review[-a-z0-9]*)\.md)$
goldens: ^packages/core/fixtures/sessions/__golden__/(failing-check|hints-test-edits|steps-mixed)(\.nodiffs)?\.export\.html$
labels: none
deps: no
schema: no
```

## References

- `context/foundation/roadmap.md:498,516`
- `docs/review-2026-12-01.md:32,37,38`
- `context/archive/2026-12-02-status-chain-2/reviews/findings.md:15–16`
- `context/archive/2026-12-02-redact-after-collapse/reviews/findings.md:15`
- `scripts/audit/README.md`

## Progress

### Phase 1 — Use core project discovery encoding in generated fixtures

#### Automated

- [x] 1.1 The existing smoke assertions run against an underscored synthetic path and pass.
- [x] 1.2 `pnpm check` and `pnpm demo` pass with an underscore in the effective `TMPDIR`; verify the demo privacy-check line.
- [x] 1.3 Keep generated `docs/demo/index.html` out of this phase's commit.

### Phase 2 — Show a neutral filtered check in Steps

#### Automated

- [x] 2.1 New detail regression for `pnpm test | grep FAIL` with exit 1 and empty output requires a neutral verdict and no failed action badge trigger.
- [x] 2.2 Companion synthetic tests exercise a matching failure signal, signal exit, and a non-filter failure without changing the existing assertions.
- [x] 2.3 PRE and POST status audit shows identical per-status counts and zero transitions.

### Phase 3 — Explain a conditional chain without naming unverified checks

#### Automated

- [x] 3.1 Add regressions for exit 0 and non-zero for `pnpm test || pnpm lint` that preserve statuses and require reasons without conjunctive attribution.
- [x] 3.2 Keep existing sequential `&&` label/reason tests and existing scope/family tests green.
- [x] 3.3 PRE and POST status audit shows identical per-status counts and zero transitions.

### Phase 4 — Distinguish passing test titles from masked failures

#### Automated

- [x] 4.1 Add synthetic unit cases for false positives, matching real summaries, and separate genuine failure lines next to passing titles.
- [x] 4.2 Assert the command result does not falsely open a failing status from a passing title in a masked-exit analyzer test.
- [x] 4.3 Record aggregate PRE/POST status transitions.

### Phase 5 — Refresh a running web app's token

#### Automated

- [x] 5.1 Add a jsdom integration test that checks recovery after a 403 with a new hash token.
- [x] 5.2 Add a storage-unavailable navigation case.

### Phase 6 — Count visible redacted markers in HTML export

#### Automated

- [x] 6.1 Add an export-renderer test that verifies marker and replacement counts.
- [x] 6.2 Run the export-renderer tests and the redaction/escaping corpus.
