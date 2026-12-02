**Verdict: APPROVE WITH CHANGES**

1. **[High] `cd ../x && pnpm -r test` stays broken in Phase 3.** `placeCheckScope` (`check-patterns-scope.ts:358`) returns `"whole"` and drops `prefix` (`../x`) when `r === null`; since `ev.cwd` is still `sessionRoot`, `checkScopeOf` misses `../x`. **Fix:** When `r === null && names === null && prefix !== null`, push `prefix` as a root instead of returning `"whole"`.

2. **[High] False `unchecked` on subdir/monorepo starts and symlinks.** Under Q1+Q2+Q3, starting in `repo/packages/web` and editing `repo/packages/core/a.ts` becomes `unchecked` even after `pnpm -r test` or `cd ../.. && pnpm test` (Q3 maps `../..` to `null`, covering only `sessionRoot`). Symlink mismatches (macOS `/var` vs `/private/var`) flip whole sessions `unchecked`. **Fix:** Audit real-log subdir/symlink flips first; if non-zero, inject `repoRoot` (`src/node/` toplevel + `realpath`) or stop dropping outside-tree checks in `coversNone`.

3. **[High] Q2 contradicts FR-017 without owner sign-off.** FR-017 keeps status `checked` with a `check-scope` hint and `(outside the session tree)`, whereas Q2 flips all-outside edits to `unchecked` with no hint. **Fix:** Get owner sign-off on Q2 and align FR-017 and Phase 3 tests.

4. **[Medium] Wording bug at `analyze.ts:555` / `hints.ts:435`.** Setting `scopeLabel` to "outside the session tree" yields `(scoped to outside the session tree)` and redundant hint text. **Fix:** Branch on outside-tree gaps like `REVERT_NOTE` for exact `(outside the session tree)` reason and dedicated hint text.

5. **[Medium] L13 `supersedes` logic underspecified.** Replacing `coversEdit` naively breaks post-edit `supersedes` (`analyze.test.ts:1843`) and flags failures already cleared by a later full pass. **Fix:** Match failed null-scope runs with `coveredSeq < lastCompleted.coveredSeq`, exclude in-flight overlap (`useSeq <= lastEditUse && coveredSeq > lastEdit`), and require no newer passing full/aggregate run in that family.

6. **[Medium] Tool-flag parsing errors.** `pytest --rootdir` sets config root, not test collection (cwd/positionals still run); `mvn -f` accepts a directory or `pom.xml`; `=`-forms and `vitest --root` + absolute vs relative positionals are unspecified. **Fix:** Drop `--rootdir` as a scope root; handle dir/file for `mvn -f`; support `--flag=val`; join `vitest --root` only onto relative positionals.

7. **[Low] Unverified fixtures/goldens and missing tests.** Fixture `cwd`/edit paths and golden `reason` impact are unchecked (gate forbids golden edits). Missing tests: `check-patterns-tree.ts`, `--flag="a b"`/unterminated quotes, mixed in/out-of-tree edits, `sessionRoot === null`, `~` paths, and L13 cleared by an intervening full pass. **Fix:** Verify fixtures early and add these tests.
