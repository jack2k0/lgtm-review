# K5 API cache bounds

## Outcome

A long-running local server does not retain summaries of sessions that have rotated out of discovery. Ordinary list and session polling reuses discovery metadata throughout each request, with deletion reflected by the next fresh poll. Existing API contracts and discovery behavior stay unchanged.

## Current state and evidence

At base `33993f36cf473358c44e0880a456010426438247`, `packages/core/src/node/discover.ts` returns the selected session path, mtime and optional size after stat, choosing the larger live/archive copy and resolving worktree duplicates. In `packages/cli/src/api.ts`, `createApi` keeps a path-keyed summary `cache`; rejected analyses are removed but paths absent from later discoveries are not. `projectStamp` calls `versionOf` and stats each discovered file again; `analysisFor` stats it yet again for the cache key. The session endpoint also calls `versionOf` a second time for existence. The project stamp includes per-session subagent stamps and per-root repo-script stamps, and `allAnalysesCache` holds an inheritance-marked project result. Detail, map and play caches have separate existing limits.

The kickoff reports synthetic measurements on this exact base: after rotating 64 sessions with one active, the summary map retained 64 entries; a one-session list GET made three session stat calls and its 304 made two. Opening a 20 MiB session from an already-loaded list measured median 177 ms and p95 194 ms; the tarball was under its existing budget. The roadmap budgets are under 3 seconds to open and 2 MiB for the package; the measurements are baseline observations. The kickoff names roadmap K5 and `docs/review-2026-11-09.md`; neither reference is present at this base, so these supplied measurements and this plan define the scope.

## Phase 1 — Bound summaries and reuse per-request versions

### Changes required

**Files:** `packages/cli/src/api.ts`, `packages/cli/src/api.test.ts`, `packages/cli/src/api.conditional.test.ts`; this change's context files.

**Intent — retention.** Keep summary entries only for selected paths in a completed current discovery, without allowing an older overlapping request or a late analysis completion to reinsert a path dropped by a newer discovery.

**Contract.** Preserve path, session version, root/worktree, repo-script and subagent cache-key semantics, rejected-promise cleanup, inheritance and existing response behavior. Coordinate overlapping requests so a stale discovery or slow earlier analysis cannot undo a later completed discovery's eviction; do not cancel promises still needed by their original request. After concurrent requests settle and a later discovery completes, retained summary entries are a subset of its selected paths. A path omitted by successful discovery (including a missing or rotated path), a superseded live/archive or worktree-selected path, or a failed-read entry must not remain indefinitely. Preserve the last good accepted snapshot and caches if project discovery fails; do not treat a failed discovery as an empty result. Keep the existing detail, Map and Play cache bounds and the warning set. Their keys include the current selection lifetime.

**Contract — aggregate cache.** Immediately invalidate `allAnalysesCache` whenever a successfully accepted discovery changes the selected snapshot, even if the request finishes as 404, 304, or on a detail route without calling `allAnalyses`. An older overlapping request or a late promise completion must not publish or restore an aggregate for a superseded snapshot. An earlier request whose metadata and selected lifetimes still match the accepted snapshot reuses its current aggregate generation. Existing requests may finish using their own references. In particular, after a successful empty discovery, recreating the same path with the same mtime and size must not revive the aggregate from before deletion, even without an intervening successful list request.

**Intent — request-local metadata.** Use the discovery snapshot throughout live polling, eliminating redundant session-file stats and repeated subagent-stamp work in a request.

**Contract.** Use the selected discovery entry's mtime and size together for project versions and summary/detail cache keys, and compute each needed subagent stamp at most once per request. Reuse those values in list, session, prompt detail, diff, Map, Play and titles routes; keep repo-script fingerprints and all ETag inputs intact. Normal discovery supplies size; if a compatible caller provides an entry without size, obtain valid metadata once for that exceptional entry instead of treating it as zero. For a stable synthetic fixture with one selected session, each of those live-poll routes (initial GET and unchanged conditional 304 or subsequent titles GET, plus HEAD where supported) performs at most one stat of that session JSONL path in total: discovery's stat. Do not substitute `lstat`, `access` or another existence probe to evade the budget. In a multi-session fixture apply the same bound separately to each physical candidate path: discovery may naturally stat each live and archive candidate once before choosing a winner, with no second stat of any candidate. This limit excludes archive-directory, subagent and repo-script metadata, and does not apply to the separately requested Git cross-check.

A file removed before discovery must be absent from list and return 404 on its routes. If it disappears after discovery, an in-flight request may use its prior snapshot or respond 304; a read actually attempted after removal must handle ENOENT safely without publishing fabricated content or unhandled rejection. The next fresh poll must discover the deletion, change the project ETag, remove the stale summary and return absence/404. When successful discovery observes a path's absence, a later selection of that path receives a new identity even with equal size and mtime. Track identities only for currently selected paths. Use the identity for summary and detail keys, for Map, Play and titles invalidation, and in project validators. Returning to a selection with only unchanged surviving paths reinstates its prior validators. Initial identities agree across cold servers. An independent cold server can conservatively miss a validator from a server that has since observed a later selection. The history is in memory for the current server run. A titles loader may outlive its HTTP response: capture only immutable metadata for its selected file and root stamp, never the full per-project map or snapshot list for each retained loader. Its delayed read must safely handle deletion and preserve existing expiry and missing-resource behavior. Obsolete title requests must never enqueue work or replace the current loader after awaiting analysis. Observed removal clears the departed selection's ready titles and queued jobs so equal-metadata recreation starts with fresh slots. Do not reuse session metadata across requests. Concrete-tag 304 still avoids analysis, while `If-None-Match: *` and missing resources retain their existing handling for the request snapshot. Keep authorization before API handling and preserve headers, route parsing, response shapes, and normal status codes.

**Intent — tests.** Make resource and freshness behavior observable with synthetic fixtures and deterministic scheduling, not timing or real session logs.

**Contract.** Extend the existing tests or add a narrowly scoped test seam without exposing an API route or changing public response/schema. Include:

1. Rotate at least 64 distinct selected session files through one server with only one active at a time; establish through a non-public test seam or instrumented cache behavior that after each completed subsequent discovery no absent path remains in the summary map. Old code must retain stale entries and fail this assertion. Include replacement of a live winner by an archive winner and a selected path from another worktree.
2. Deterministically suspend an earlier analysis or discovery, complete a later request after rotation, then release the older one. Both requests settle without stale paths being reintroduced; a subsequent request returns the current correct content. Also exercise rejected analysis cleanup and a removed/reappearing path.
3. Count stat calls on the selected session path, and independently on each path in a multi-session live/archive fixture, for first and unchanged requests to list, session, prompt detail, diff, Map, Play and titles, plus HEAD where supported. Enforce at most one discovery stat per selected file; reject substitute existence probes. The old implementation exceeds this bound. Assert bodies, ETags and 304 behavior for conditional routes, no repeat analysis on a concrete-tag 304, and titles' existing non-conditional behavior.
4. With titles enabled, retain and invoke the captured async loader after the HTTP response and assert it does not repeat the session stat or retain the whole project snapshot; check deletion/expiry and the next request's 404 behavior.
5. Prime the aggregate cache, delete the only session, observe empty discovery via a 404/detail path without a list request, then recreate the same path with the same mtime and size but distinguishable synthetic contents. The next list and session response must show the new contents; old code revives the stale aggregate. Also hold an old request over the empty discovery and ensure it cannot republish that aggregate. Separately, simulate failed project discovery and verify the last accepted snapshot/cache is retained rather than treated as empty.
6. Delete a selected file before discovery and assert absence/404. Separately suspend an in-flight request after discovery, remove the file, and verify safe attempted-read failure or the permitted snapshot response, followed by a fresh poll that reflects deletion. Recreate or grow it and verify fresh content/ETag. Cover optional missing size, same-size mtime change, subagent growth, repo-script changes, worktree-label changes, and live/archive winner changes. Existing conditional/auth, subagent, worktree and archive tests remain unchanged and passing.

### Round 1 findings and regressions

- Both reviewers confirmed that an older unchanged titles request could install a loader that always expired and leave a title permanently absent for that stamp. An unchanged delayed Map or Play request also repeated the summary analysis. Hold discovery open while a later request accepts the same snapshot, then verify the real titler produces a title and Map and Play reuse analysis. Hold a title request in analysis over a changed snapshot and verify it never replaces the current loader.
- Both reviewers confirmed that same-path, equal-metadata recreation after observed absence could return 304 to the old validator and reuse stale bounded body or title data. Prime all polling routes and a title loader, observe absence via a 404, recreate distinguishable bytes at the same mtime and size, check that every old conditional tag receives 200, and verify current summaries, detail, diff, Map, Play and title inputs. Verify retired ready titles are cleared and new titles resolve.

### Verification

#### Automated verification

- Run each bug regression for stale retention, aggregate revival, overlapping publication, or excess stats against base and record its specific failure. Existing-compatible deletion, failed-discovery, optional-size and invalidation cases are baseline-green controls; do not claim each must fail old code. Then run the focused `pnpm --filter lgtm-review exec vitest run src/api.test.ts src/api.conditional.test.ts src/api.worktrees.test.ts src/archive.test.ts` and the related existing API suites. Exercise cache state with a deterministic test seam, not heap size or elapsed time.
- Run `pnpm check` and `node scripts/gate.mjs --base main --plan context/changes/api-cache-bounds/plan.md` before the phase commit. Record the literal final check lines and full gate block, explaining exit 2 advisories.
- Run the existing sequential performance suite as part of `pnpm check`; do not add timing assertions to ordinary tests. Repeat the local synthetic Chromium already-loaded-list 20 MiB open measurement and report median and p95 against the roadmap budget of under 3 seconds. Measure the packed tarball against the 2 MiB limit; report both results, baseline and measurement method.

#### Manual verification

- Review the High-tier API diff and two independent reviewer findings, including cross-verification of every Important finding. Run the clean merge gate per `REVIEW.md` after the ledger is committed. The owner reviews the High gate before push.

## Out of scope

No schema or public API changes, dependencies, fixture or golden edits, CI changes, broad caching redesign, status-rule changes, new persistent state, or live-session-log inspection. Discovery's archive/worktree winner policy and all existing security boundaries remain as they are.

```gate
allow: ^packages/cli/src/api(\.conditional)?(\.test)?\.ts$
allow: ^context/changes/api-cache-bounds/
labels: none
deps: no
schema: no
```

## Progress

### Phase 1 — Bound summaries and reuse per-request versions

#### Automated

- [x] 1.1 Synthetic regressions reproduce unbounded retention and duplicate stats on base. — 2bf1051
- [x] 1.2 Summary and aggregate eviction and request-local version regressions pass, including concurrent, invalidation and deletion cases. — 2bf1051
- [x] 1.3 Full check and phase gate are recorded. — 2bf1051

#### Manual

- [ ] 1.4 High-tier independent review and merge gate completed.
