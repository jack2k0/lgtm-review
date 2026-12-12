# K6 shared session analysis

## Outcome

CLI list/summary, API and export use the same file-analysis setup and archived/worktree annotation. Export reuses the bounded per-root repository-script loading pattern. An explicitly enabled debug channel can identify a swallowed per-file reader failure by fixed operation and safe error category without disclosing session data.

## Starting point

The implementation base is reviewed K5 `feb22ec461bb8d1d2d29d9a14c500eb6615ad7c7`. `packages/cli/src/sessions.ts` uses a per-invocation root-to-Promise map, analyzes summary files sequentially, applies archived/worktree metadata, and passes failures to its caller's `onError`. API summary and detail caches separately load repository scripts, invoke `analyzeFile` or `analyzeFileDetail`, annotate results, and swallow rejected per-file reads. `export.ts` independently repeats the root map, detail and sibling summary reads, annotation and sibling-skip handling before marking inheritance. Export's selected-file failure already has a user-facing error. K5's cache keys, selection lifetimes, snapshots and bounded detail/map/play caches are part of the current contract.

## Phase 1 — Share readers and safe diagnostics

### Changes required

**Files:** `packages/cli/src/{sessions,api,export}.ts`, new `packages/cli/src/sessions.test.ts` if useful, existing `packages/cli/src/{api,export}.test.ts`, and this change's context. Use the smallest subset. The main-relative gate also includes the exact inherited K5 files; do not edit unrelated files.

**Intent — common file analysis.** Centralize repeated reader setup and archived/worktree annotation in small helpers in the existing `sessions.ts`. Support both core readers without losing the detail reader's analyzer or details. Keep `analyzeSessions`' signature and ordering and its existing `onError(file, error)` contract.

**Contract.** Both modes must pass the same selected physical path, `sessionId`, synthetic file label, root-specific `RepoScripts` and analysis options as today. Preserve optional `archived` and `worktree` fields exactly, including their absence. Return unmodified analysis/analyzer results apart from the existing metadata annotation. Preserve sequential iteration, failure isolation and input ordering. Use the existing per-run root-to-Promise repository reader for CLI and export; the selected export detail and sibling summaries must share that reader, with each root loaded once per invocation and no global cache. Preserve selected export as first input to `markInherited`, sibling ordering, prefix selection, selected-file errors, redaction, diff caps, output bytes and writes. Preserve `onError` invocation and existing CLI diagnostics exactly.

**Intent — API integration.** Reuse the shared file readers while keeping API request and cache ownership in `api.ts`.

**Contract.** Do not route API requests through a global or cross-request repo reader: retain repo-script freshness, key construction, per-path summary and detail caches, K5 request-local metadata/stat budget, selection lifetimes, stale-request guards, ETags, 304 behavior, title loader behavior, archive/worktree winner handling and auth/error responses. Preserve in-flight Promise sharing, rejection cleanup and retry. A helper must not add file stats, alter cached objects or persist full project snapshots. Do not change discovery, schemas, server access, status rules or UI.

**Intent — private diagnostic.** Make specifically verified swallowed per-file failures observable only when explicitly opted in, without changing user-facing errors or normal output.

**Contract.** Use Node's `node:util` `debuglog` with a fixed namespace such as `lgtm-session`. Emit only fixed operation identifiers (API summary, API detail, export sibling summary) and a category from a finite allowlist `ENOENT`, `EACCES`, `EPERM`, `EIO`, or `UNKNOWN`; map missing, unexpected, non-string or hostile error codes to `UNKNOWN`. Never interpolate error messages, stack, path, filename, session id, prompt/log content, credentials, token, or arbitrary `error.code` in this new channel. Default operation is silent; `NODE_DEBUG=lgtm-session` enables the fixed diagnostic. Cover actual per-file catch paths, not the top-level API catch, discovery warnings, export selected-file failure or filesystem write checks. Existing explicitly reported errors remain unchanged. Prevent repeated awaits of the same failed cached Promise from multiplying the diagnostic; do not change retry behavior.

### Verification

#### Automated verification

- Add deterministic synthetic tests for summary and detail helpers: correct root-specific options, archived/worktree present or absent, the detail analyzer, sequential order, one repository-script load per root per bounded invocation, sibling failure continuation, and unchanged `onError` error identity. Test API and export caller integration, including selected detail plus sibling inheritance with multiple roots and an unreadable sibling. Keep existing test expectations and golden files unchanged.
- Reproduce at least one currently swallowed synthetic API per-file failure and one export sibling failure on the base: default output remains silent and no opted-in diagnostic exists. On the candidate, test the actual catches with debug disabled and enabled in isolated processes or another reliable `NODE_DEBUG`-initialized harness. Assert the exact fixed operation/category, one report per failed load, and continued response/export behavior; inject `ENOENT`, an unknown code and malicious message/code containing distinct synthetic canaries, paths and token-like strings. Assert none of those raw values appear in new debug output. A selected export failure retains its existing user-facing error. No raw real logs.
- Run focused `pnpm --filter lgtm-review exec vitest run src/sessions.test.ts src/api.test.ts src/api.conditional.test.ts src/api.worktrees.test.ts src/api.titles.test.ts src/export.test.ts src/archive.test.ts` (omit the new test path only if its tests are instead in existing scoped tests). Run the existing CLI perf tests sequentially through `pnpm check`; maintain existing performance budgets and K5 per-poll stat regressions. Run `pnpm install --frozen-lockfile` and `pnpm check`.
- Run `node scripts/gate.mjs --base main --plan context/changes/shared-session-analysis/plan.md --run-check` and `node scripts/gate.mjs --base feb22ec461bb8d1d2d29d9a14c500eb6615ad7c7 --plan context/changes/shared-session-analysis/plan.md`. Record literal final check lines and both full gate blocks, explaining advisories. The isolated gate shows only K6; main-relative comparison includes K5. Hold the phase for review before committing.

#### Manual verification

- Two independent High-tier reviewers review the phase and cross-verify each Important finding. Resolve the ledger, run the clean merge gate under `REVIEW.md`, and have the owner review the gate before push.

## Out of scope

No schema, dependencies, CI, existing fixtures or golden edits, API contract changes, real-log inspection, broad cache redesign, global repository-script memoization, new user-facing debug command or change to existing access diagnostics.

```gate
allow: ^packages/cli/src/(sessions|api|export)(\.test)?\.ts$
allow: ^packages/cli/src/api\.conditional\.test\.ts$
allow: ^context/changes/api-cache-bounds/(change|plan|plan-brief)\.md$
allow: ^context/changes/api-cache-bounds/reviews/(findings|impl-review-phase-1)\.md$
allow: ^context/changes/shared-session-analysis/
labels: none
deps: no
schema: no
```

## Progress

### Phase 1 — Share readers and safe diagnostics

#### Automated

- [ ] 1.1 Synthetic failures establish the previous absence of opt-in diagnostics and verify safe default silence.
- [ ] 1.2 Shared readers and API/export integration pass parity, privacy, K5 and retry regressions.
- [ ] 1.3 Full check and both phase gates are recorded.

#### Manual

- [ ] 1.4 Independent High-tier review and clean merge gate are completed.
