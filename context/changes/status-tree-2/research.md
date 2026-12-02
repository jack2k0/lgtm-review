# S-43 status-tree-2: research (read-only, main @ 2bdb5a6)

Re-located after S-53/54/55. Line numbers are current. Archive note: S-37 is NOT in `context/archive/`; its plan and review are in `context/changes/status-tree/` (plan.md, reviews/findings.md). `git log` has its merge `1554234`.

## 0. Where the code is now

| Roadmap/review ref | Now |
| --- | --- |
| `scope.ts:232` (null scope covers) | `scope.ts:232` unchanged: `c.scope === null ? agentWorktreeRoot(f.path) === null : scopeCoversPath(...)` (inside `scopeGaps`, 223-237) |
| `analyze.ts:449-454` | `coversNone` at `analyze.ts:430-436` (`c.scope === null \|\| c.scope.worktree === undefined \|\| scopeCoversPath`) |
| `scope.ts:44-53` | `resolveScope` loop, `scope.ts:44-53` unchanged; ancestor test is line 46 |
| `check-patterns-classify.ts:234-236` | `tokens()` at `check-patterns-classify.ts:246-248` (`s.split(/\s+/)`) |
| `analyze.ts:515-524` (L13) | hiddenFailure use at `analyze.ts:514-520`, supersedes at `559-572` |

Pipeline: `placeCheckScope` (`check-patterns-scope.ts:338-376`) returns `string[] | "whole" | {unplaced}`; `checkScopeOf` (`analyze.ts:346-352`, call at 807 with `ev.cwd ?? parser.meta().cwd` and session root = `parser.meta().cwd`) → `resolveCheckScope` (`scope.ts:61-68`) → `ResolvedScope | null` (null = whole). `null` is consumed in three places: `scopeGaps` (`scope.ts:232`), `coversNone` (`analyze.ts:430-436`), `judge` label "main checkout" (`analyze.ts:550`) and `supersedes` (`analyze.ts:561-566`, `c.scope === null` means "full run"). No git toplevel exists in core: `analyze.ts:960` comment says "no separate git toplevel"; the only roots known are the call cwd and the first session cwd. `src/node/` is the only fs code.

## 1. Null-scope (whole-project) check

Today a null scope covers EVERY absolute edited path that is not under `.claude/worktrees/<id>` (`scope.ts:232`; `agentWorktreeRoot` regex `scope.ts:89`; mirrored in `coversNone` `analyze.ts:433-434`). Nothing compares the edit path with the session root or the check cwd. Hence:
- Sibling git worktree (`../repo-x/src/a.ts`, not `.claude/worktrees`): edit covered by a root check run in the main tree. Covered (wrong).
- Other repo / absolute path outside session (`/Users/u/other/f.ts`, `~/…`): covered (wrong).
- Check run FROM a sibling worktree or other repo with a "whole" command: `resolveScope` is not even reached for "whole" (`scope.ts:62`), so scope = null and it covers the session's main-tree edits (wrong in the other direction). With a root list (`.`), `resolveScope` gives root = cwd, outside the session, an ordinary scope (OK today, test `scope.test.ts:24`).
- "whole" is returned for: `pnpm -r`, globs, scripts, `cd $VAR`/`cd ~`/`cd -`, gh, unknown (`check-patterns-scope.ts:344-345, 357-358, 376`). `cd ../other && pnpm -r test` gives "whole" although it ran in `../other` (cd is dropped, roots never built). Real hole.

Minimal change point (all in core, pure):
1. `checkScopeOf` (`analyze.ts:346`): when `placed === "whole"` and cwd is known, absolute and NOT inside the session root (and not an agent worktree, handled by 348-351), return a scope rooted at cwd (`roots:[cwd]`, outside label) instead of null. Also make `resolveCheckScope` do it for the "whole" branch (`scope.ts:62`, today returns null before looking at paths).
2. `scopeGaps` (`scope.ts:232`) and `coversNone` (`analyze.ts:433`): for `scope === null` require the edited path to be under the session root. This needs the session root in `ScopeCheck`/closure; new field or capture at record time. Cleaner: make null mean "session tree" and add a `ResolvedScope`-free helper `inTree(path, sessionRoot)`; or resolve whole to `{roots:[sessionRoot]}` at 807 (loses `scope===null` cheapness and `supersedes` semantics at `analyze.ts:561-566`, label "main checkout" at 550). Recommendation: keep null, add `sessionRoot` to `scopeGaps`/`coversNone` args.
3. Gap label: line 550 says "main checkout"; for an outside edit use "outside the session tree" (new `outOfScope` text; hint reason built at `hints.ts:434-435`).
Git toplevel variant (roadmap alt.): needs fs, so a new injected option on `AnalyzeOptions` (`analyze.ts:10-30`) fed from `src/node/`. Default: session root only. Risk: session started in a subdir (first cwd = `repo/packages/web`) with edits at `repo/x.ts` would flip from covered to uncovered. This is why the real-log audit is mandatory; measure counts only, never content.

Status consequence: a gap only adds a `check-scope` hint, status stays `checked`; but if EVERY edited code path is outside the tree, `coversNone` (`analyze.ts:430-436`) drops the check and status becomes `unchecked` ("no checks ran"), as for worktrees (S-37). Edits to files outside the session root that are classed `code` (e.g. dotfiles under `~`) become unchecked. Open question Q2.

Conflicts (do not edit): `analyze.test.ts:756` SC-3, `:739` SC-1, `:790-` SC-5/6 all use `P=/home/user/project` for edits and cwd, so inside-tree: no conflict expected. `analyze.test.ts:1081-1096` worktree tests unchanged by (1)(2) (worktree path untouched). Fixtures: no fixture in `packages/core/fixtures/sessions` contains `../` paths (grep), but several use `/home/user/...` paths; verify with `pnpm check` that no golden under `__golden__/` flips (candidate: `scoped-checks`, `checked-basic`, `git-ops`; edits there may use a different root than the session `cwd`, check each fixture's first-line `cwd` vs edit paths).

## 2. Root outside the session as an ordinary scope (`scope.ts:44-53`)

Current (line 46): `root === "/" || root === session || session.startsWith(childPrefix(root))` returns null (whole) when the root is the session or an ANCESTOR of it. A root that is a sibling/outside (not ancestor) is already an ordinary scope with `…/a/b` label (`scope.ts:78, 107-110`; test `scope.test.ts:24`). So what is wrong is the ancestor case: `vitest ../x`-style is fine, but `cd .. && pnpm test`, `pnpm -C .. test`, `go test ../...` (root = parent of session) make a whole check, covering the session tree and, via 232, everything. Under the new rule an ancestor root can legitimately cover the whole session tree AND outside edits under that ancestor. Minimal change: keep the ancestor => whole-of-session behaviour but return a scope `{roots:[ancestor]}` (not null) so `scopeCovers` (`scope.ts:171-187`, prefix match) decides per path; `labelOf` already prints it. The `/` case: keep null-like only if the owner accepts "covers everything". `scope.test.ts:28-31` ("an ancestor of the session root is not scoped", expects `resolveScope([".."],R,R)` and `["/"]` null) CONFLICTS with returning a scope. Avoid conflict: leave `resolveScope` as is and handle the ancestor in the caller (null scope is then "whole of the session tree plus ancestor", paths outside session still uncovered unless under that ancestor, so need the root retained). Cheapest honest option: treat ancestor as null, accept it covers only the session tree (the new rule 1 gives that for free). Outside-the-ancestor edits stay uncovered, which is correct; edits under the ancestor but outside the session become false gaps (mild, conservative). Recommend this; no test change.

## 3. Outside path arguments

`segmentRoots` (`check-patterns-scope.ts:159-259`):
- vitest (`:196-201`): positional paths become roots verbatim; `../x` joins prefix (`joinPrefix` `:27`) and resolves in `resolveScope` to a sibling => ordinary scope today (works unless `..` reaches an ancestor). `--root/--dir` used only when no positionals; `-r` is in `VITEST_OPTS`.  Positional AND `--root` together: `--root` ignored (wrong base for positionals).
- jest (`:202-205`): `--rootDir` is in `JEST_OPTS` (value consumed) but NOT read as a root: `jest --rootDir ../x` gives root "." (the cwd), i.e. covers the cwd tree. Wrong.
- pytest (`:207-209`): `--rootdir` consumed, ignored; positionals only; `-c` config ignored. Same hole.
- cargo (`:236-237`): `--manifest-path` makes the whole segment null => "whole" (`:357`) => covers the session. Should become a root = dir of the manifest (`dirOfFileRoot(p,[".toml"])`). `-p/--package/--workspace` stay null (named). Note null here also falls to `namedPackages` (`:358`), which is pm-only, so "whole".
- mvn/gradle `-f` (`:239-243`) and `-p`: same null => whole; `-f ../pom.xml` should be a root.
- tsc `-p ../x/tsconfig.json` already a root via `dirOfFileRoot` (`:222-226`); go `./../x/...` uses `goRoot` (`:178-183`, requires leading `.`); dotnet ok.
- `cd /abs` works (test `check-patterns.test.ts:594`).
Minimal change: per-tool, read the option value as root: jest `--rootDir`, pytest `--rootdir`, vitest `--root/--dir` (also with positionals, join), cargo/mvn `--manifest-path`/`-f` (dir of file). Plus the "whole outside cwd" rule from section 1 makes any residual "whole" safe when cwd is outside.
Conflicts: `check-patterns.test.ts` has no `--manifest-path`, `--rootDir` or `--rootdir` expectation (grep); cargo cases around `:588-700` expect `["."]` for plain cargo; existing `pnpm test -- --testNamePattern u` (`:379`) only about checks classification. Existing expectations for `cargo test -p x` (null) stay. No known conflict; confirm with `pnpm --filter core test` after the plan.

## 4. Quote-aware `tokens()` (L5)

`tokens()` (`check-patterns-classify.ts:246-248`) splits on whitespace, so `-t 'adds numbers'` becomes `'adds`, `numbers'`; `unquote()` (`:123-125`, whole-token only) then cannot repair it. The second half becomes a positional => bogus root `numbers'` (vitest `pos`, pytest `-k "a and b"` etc.). The scope path calls `tokens(s).map(unquote)` (`check-patterns-scope.ts:349`, `check-patterns-tree.ts:97`); 8 other callers use `tokens` raw (`classify.ts:591,619,633,662`, `evidence.ts:25,71`, `family.ts:186`) for flag detection (`--exit-zero`, help flags), where quoting rarely matters.
Minimal change: make `tokens()` honour single/double quotes (keep quotes in the token so `unquote` still works; do not process backslash escapes beyond `\"` in double quotes; unterminated quote takes the rest). Fail closed: unterminated => one token. Or add `quotedTokens()` used only at scope/tree call sites (349, 97) to avoid changing 8 other call sites. Recommend the second (smaller blast radius), unless audit shows identical results.
Tests at risk: `analyze.test.ts:563-568` (`pytest -k "exit code 0"`, background; reason string comes from the command text, not tokens; `-k` value joins correctly under new tokens, no conflict). Add tests; no label/golden touches expected. Also `AGENTS.md` bug rule: add a failing-on-old-code test.

## 5. L13: failing full run, edit, green scoped check

Today (`analyze.ts:512-577`): a check counts only if `coversEdit` (`:328-330`: result AFTER last edit result and launched AFTER last edit launch). A full run that failed BEFORE the last edit is simply not in `hiddenFailure` (`:458-460` filters by `coversEdit`) and not in `supersedes` (`:563` also `coversEdit`). So `edit e1 → pnpm test (fails) → edit e2 → cd packages/web && pnpm test (passes)` gives `checked`, reason `pnpm test passed after last edit (scoped to packages/web)`, with no hint of the earlier failure (the L13 bug). The note "earlier full run failed" appears only when the failing full run was after the last edit (test `analyze.test.ts:1843-1852`, edit before the failure). Edge: failure launched before the last edit but result after it is explicitly NOT an earlier full run (test `:2362-2375`) and not failing (`:2340-2351`).
Owner (ORCHESTRATION.md:46, roadmap:453-455): the failing full run must stay visible. Minimal change point: in the `supersedes` computation (`analyze.ts:559-572`) replace the `coversEdit(c, lastEdit, lastEditUse)` requirement by "completed, `checkFailed`, `scope === null`, newest in its family before `lastCompleted`, finished before the last edit (`c.coveredSeq < lastEdit`), no passing full run of that family since" and keep the launch-before-last-edit-but-finished-after exclusion (those two tests stay valid because their failure finishes after the edit). Visibility form: default = keep `checked` but extend the note to `(earlier full run failed before the last edit)`, reuse the same `scopeNote` path. Stronger option (status `failing`) would flip `checked` and risk other tests; owner wording "stays visible" supports the note. If the scoped pass is of the same scope or null (a full run) the full pass clears it; only a scoped pass (scope !== null) triggers, as today (`:561`).
Tests: existing ones unchanged; add one for the L13 shape plus one where a later full pass clears it. Labels/goldens: `scoped-checks.labels.json` / failing-check fixtures need a run to see whether a label reason text includes the note (reasons appear in goldens: grep `"reason"` in `__golden__` before implementing).

## 6. FR-017 wording (`context/foundation/prd.md:158`)

Current: "FR-017: Developer sees when the check that made a prompt `checked` ran only on part of the repository (path arguments of test, lint and type-check runners; `cd <dir> && …`; a directory or path-style package filter such as `pnpm -C <dir>`, `--filter ./<dir>`, `npm --prefix <dir>`; Go package patterns) while edited code files lie outside that part: each such file gets a `check-scope` hint (severity warn) and the reason ends with "(scoped to <scope>)". The status stays `checked`; named package filters and test-name filters are not resolved. Priority: should-have (slice S-18). Measured on real logs (2026-10-25): no status changed; 2 of 162 prompts flagged."
Note: named package filters are already "unplaced" (S-37) so "are not resolved" is stale-ish (they cover only a same-named package dir); S-37 plan said FR-017 stays. Proposed append/replace (decision: owner YES 2026-11-18):
"... A check also covers only the tree it ran in: a whole-project run covers the edited files under the session tree (the session root), not a file in a sibling worktree, another repository or any absolute path outside it, and a check run from such a directory covers none of the session's files; each uncovered file gets the same `check-scope` hint, the reason ends with "(scoped to <scope>)" or "(outside the session tree)". Path arguments that point elsewhere (`vitest ../x`, `--manifest-path`, `--rootDir`, `--rootdir`) and quoted option values (`-t 'a b'`) are read as a scope or ignored, as for any scoped check. A passing scoped check after a failing full run and a later edit keeps the failure in the reason ("earlier full run failed")."
Also update the measurement sentence only after the audit (new numbers). Roadmap row S-43 line 437 + note 453 should record done after merge.

## 7. Recommended phases (one rule each, one worktree `../lgtm-review-status-tree-2`, branch `change/status-tree-2`; plan gate `schema: no`, `deps: no`; goldens listed only if the audit shows a flip)

1. Quote-aware tokens for scope (L5): `quotedTokens` at `check-patterns-scope.ts:349`/`check-patterns-tree.ts:97`. Tests in `check-patterns.test.ts` (`-t 'a b'` gives root ".", `-k "a and b"`).
2. Outside path arguments: jest `--rootDir`, pytest `--rootdir`, vitest `--root` with positionals, cargo/mvn `--manifest-path`/`-f`, in `segmentRoots`. Tests in `check-patterns.test.ts`.
3. Tree rule (H2): `checkScopeOf` whole-from-outside-cwd gets a cwd-rooted scope; null scope covers only paths under the session root (`scopeGaps`, `coversNone`, label "outside the session tree"). Tests in `scope.test.ts`/`analyze.test.ts` (sibling worktree edit, outside absolute edit, check from sibling dir, `cd ../x && pnpm -r test`).
4. L13: extend `supersedes` (`analyze.ts:559-572`). One test.
5. Docs: FR-017 in `prd.md`, roadmap. Real-log audit PRE vs POST as aggregate counts only (status counts, check-scope hint counts); no session text pasted (AGENTS.md Privacy).
Order 1,2 then 3 (3 is the status-changing one), 4 last; each phase needs `node scripts/gate.mjs --base main` and `pnpm check`.

## 8. Open questions (defaults)

- Q1 session root vs git toplevel: default session root only (no fs in core). Risk: session started in a subdirectory. Audit counts decide; if flips, add an injected `repoRoot` option.
- Q2 all edited files outside the tree: default `unchecked` ("no checks ran") via `coversNone`, as for agent worktrees. Alternative: keep `checked` plus hint. Needs owner OK only if the audit shows home/dotfile edits flipping.
- Q3 ancestor root (`cd ..`): default whole-of-session (section 2), no `scope.test.ts` change.
- Q4 L13 form: default note on `checked`, not `failing` (owner said "stays visible").
- Q5 a check run from a sibling worktree with "whole": default covers nothing of the session (rooted at its cwd).
- Q6 `tokens()` global or scope-only: default scope-only helper.
- Q7 label text for outside edits: default "outside the session tree"; hint reason text at `hints.ts:435` then reads "outside the scope of the passing check (outside the session tree)"; consider a dedicated wording (plan decides, golden impact via `hints.test.ts`).
- Untested assumption: no fixture under `packages/core/fixtures/sessions` has edits outside its session cwd; verify by running `pnpm check` after phase 3 (I did not run it).
