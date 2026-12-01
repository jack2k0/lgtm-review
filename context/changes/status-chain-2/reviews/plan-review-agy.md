**Verdict: APPROVE WITH CHANGES**

Deferring `T && x &` (`analyze.test.ts:1903`) and keeping `| tail` observed (`masked-exit.labels.json` + ~12 expectations; `tail` preserves summaries) are reasonable under `AGENTS.md`. Common commands (`cd x && pnpm test`, `pnpm test || echo failed`, `npm ci || npm install && npm test`) are safe, and no existing expectations/labels change if `filtered` stays separate.

1. **[High] Phase 3/4 wiring breaks exit-0 failure detection (`analyze.ts:840`).**
   `classifyCommand` leaves `unreliable = false` for `true || T` and `! T` (no trailing operator). Because `analyze.ts:840` gates `findMaskedFailure` on `use.check.unreliable`, exit-0 runs with `2 failed` get `line = null` and are hidden instead of `failing`, breaking Phase 3/4's own tests.
   **Fix:** Call `findMaskedFailure` when `use.check.unreliable || use.check.exitNotOwned || use.check.unobserved`, and add skipped/negated indices to `unobservedSegments` so `checkFamilies` excludes them.

2. **[High] Phase 3 shell semantics (`||` non-zero, `false` after `||`, multi-check, `filtered`).**
   - In `A || T`, exit 0 may skip `T`, but exit ≠ 0 proves `A` failed and `T` ran and failed (unless `A` is `exit`/`return`). Wiring `||` into bidirectional `exitNotOwned` hides real failures (`test -f x || pnpm test`, `pnpm test || pnpm lint`).
   - Left-associativity: `(true || false) && T` runs `T`.
   - Folding `filtered` into bidirectional `exitNotOwned` would hide clean exit-0 `| grep`/`| awk` checks and break existing tests.
   **Fix:** Keep `||` exit-0-only (`unobserved`); reserve non-zero hiding for `!`, `false &&`, and `exit`/`return`. Only treat `false`/`exit`/`return` as skipping when not preceded by `||` in the same and-or list. Aggregate command flags with `.every(...)` over check segments (like `resultUnobserved`), never `.some(...)`. Keep `filtered` non-zero-only.

3. **[Medium] Phase 1 flake8 regex catches timestamps/non-Python logs and misses ANSI/indent.**
   `^\S+:\d+:\d+: [EFWC]\d{3} ` matches `2026-12-01T12:34:56: E200 ok` and non-Python warnings, while bare `^` misses ANSI-coloured/indented output (`findMaskedFailure` tests per-line using `LINE_START`).
   **Fix:** Use `${LINE_START}\S+\.pyi?:\d+:\d+: [EFWC]\d{3} ` (no `m` flag needed).

4. **[Medium] Phase 2 & 4 precedence gaps.**
   - Phase 2: In `T >/dev/null 2>&1 && a | b`, `|` binds tighter than `&&` and cannot mask `T` failing. **Fix:** Mask on `segs[i].op === "|"` or later `||`, `;`, `\n` (not later `|`).
   - Phase 4: `!` negates the whole pipeline (`! a | T`), not only segment 0. **Fix:** Walk back across `|` and check `isNegated` on the pipeline head.

5. **[Low] Missing tests.**
   Add: `foo || pnpm test` exit 1 → `failing`; `exit 0 && T`, `exit 1 && T`, `return 0 && T`; `true || false && T`; `npm ci || npm install && npm test`; `pnpm test || pnpm lint` (exit 0 & 1); `! FOO=1 T`, `! echo x | T`; `T >/dev/null 2>&1 && echo ok\ntrue`; `T | head -n 20` with failure text → `failing`; ANSI flake8 line + timestamp non-match (`2026-12-01T12:34:56: E200 ok`).
