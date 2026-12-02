**Verdict: APPROVE WITH CHANGES**

1. **[High] `orderedSeq` re-base breaks `after-check` under concurrent checks** (`analyze.ts:981`).
   Re-basing `after-check` to `use.check.useSeq + 0.5` pulls an edit landing at `seq` backward. If check B launches at `2` and passes at `3` while `pnpm test && sed -i a.ts` (`useSeq=1`, `resSeq=4`) runs, the edit gets `1.5 < 2` and B falsely covers it; similarly for `unknown` (`1`) or an `ignored` check.
   **Fix:** Keep `after-check` at `seq + 0.5` (always `> use.check.useSeq` and after concurrent checks). Re-base only `before-check` (`useSeq - 0.5`) and `unknown` (`useSeq`) when `use.check !== null && !use.check.ignored` (preserving `:383` and `:446-447`).

2. **[High] Audit criterion contradicts Q-A and Q-C** (Plan "Desired End State").
   Requiring every real-log status delta to be `checked → unchecked` misses three valid/possible transitions: `failing → unchecked` (Q-C), `failing ↔ checked` (Q-A when concurrent same-family or `aggregate` checks finish out of launch order), and `unchecked → checked` (background `before-check` shell edits).
   **Fix:** Bucket all transition pairs in `reviews/audit.md` and treat any `failing → checked` flip as a blocker to revisit Q-A.

3. **[Medium] Q-A risk is inverted; earlier-launched failures can be hidden** (`analyze.ts:421-434, 471-474, 521-532`).
   Launch order does *not* hide a later-launched failure behind an earlier-launched pass (`3 > 2`). It hides an *earlier-launched, late-finishing* failure behind a *later-launched* same-family or `aggregate` pass (including arbitrary parallel `tool_use` block order); `supersedes` only flags this when the pass is scoped.
   **Fix:** Accept Q-A (matches `:631`) conditionally on zero `failing → checked` audit hits; otherwise keep launch-based coverage while preferring unresolved concurrent failures in `hiddenFailure`. Update `analyze.ts:116` ("newest result" becomes launch order).

4. **[Medium] Test plan inaccuracy and missing coverage.**
   "Each new test fails on the old code" is false for `check result first, edit result after` and the same-command regression tests (they already pass today).
   **Fix:** Scope the old-code failure proof to edit-before-check-result cases, and add tests for: parallel `(edit, check)` block order (Q-B), concurrent `pnpm test && sed -i` + passing check (Finding 1), overlapping launch-order fail/pass pair (Q-A), and subagent edit during parent check.

5. **[Low] Stale comments and existing expectations** (Q-B..Q-D).
   Q-B, Q-C, and Q-D are sound; existing labels and `:383, :446-447, :631, :637, :1234, :1310` stay safe (verify `:128-137` when running).
   **Fix:** Also update stale comments at `analyze.ts:82-83` ("before the result") and `:501` ("finished").
