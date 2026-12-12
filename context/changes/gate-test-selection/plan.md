# K4 test selection gate implementation plan

## Outcome

Make the Node gate fail when a changed test file introduces a direct test or suite declaration with a `.skip` or `.only` modifier. Leave legitimate conditional and runtime skips available. This check runs as part of the existing gate for local comparisons and CI.

## Current state

At S-49 commit `8597067d46ed73475476251f4c7289243fd9eb98`, synthetic additions of `test.skip` and `test.only` each produced exit 0 while the original test stayed intact. `run` collects changed test paths, but `removedLines` checks old expectation lines and its diff reader can omit added files. A separate added-declaration comparison belongs in `run` alongside the existing removed-expectation verdict. [Gate](../../../scripts/gate.mjs)

`findTableLines` owns the S-49 assertion and parameter-table behavior. Review of K4’s initial token walker reproduced four gaps involving typed `.each` and TSX generics, regex after declarations and `for ... of`, CR-only comments, and a checkout path ending with a space. Use the existing locked TypeScript parser for K4 selection and retain the S-49 walker for its established checks. The gate currently starts directly on Node 22 after checkout, so its job now needs a frozen install with install scripts disabled. [CI workflow](../../../.github/workflows/ci.yml)

## Phase 1: Reject added skip and focus declarations

### Behavior

- Use the existing test/spec extensions in `TEST_RE`. Find completed calls rooted at the standalone identifiers `test`, `it` and `describe`. Recognize a static dot-member `skip` or `only` in their modifier chain, including multiline chains, intervening comments, and modifiers such as `concurrent`, `sequential`, and suite `shuffle` in supported positions. For `.each`, cover array literals, table identifiers, typed factory calls, nested call arguments, and tagged templates followed by the registration call. Count each call site once, independent of the number of modifiers or expanded rows. A reference such as `const candidate = test.skip` without a declaration call falls outside this check. [Vitest test API](https://vitest.dev/api/test), [Vitest suite API](https://vitest.dev/api/describe)
- Treat a chain with only `skipIf` or `runIf` as conditional. Runtime calls such as `t.skip()` and other objects' methods, such as `fixture.test.skip()`, remain outside the check. Ignore comments, quoted strings, raw template text and regex literals, including code represented as strings in fixtures. Code inside a template interpolation is executable and must be considered separately from the raw template text. [Vitest test API](https://vitest.dev/api/test), [Node test runner](https://nodejs.org/api/test.html)
- In `.tsx` files, distinguish JSX child text and quoted attributes from JavaScript expressions inside `{...}`. Resume JavaScript scanning immediately after complete JSX elements and fragments, including nested tags. Distinguish JSX openers from TypeScript generic syntax and comparison operators. In JavaScript regions, honor parser distinctions among regex literals, division, and division assignments. Preserve line evidence across LF, CRLF, CR-only, U+2028 and U+2029 source.
- Compare occurrence counts in before and after snapshots. Match stable registrations on unchanged lines first so an added duplicate is reported at its new location. Pair remaining declarations one-for-one by normalized complete declaration across touched test files, ignoring formatting and comments where they are lexical trivia. Retain the declaration’s root, modifiers, registration arguments and inline body in the signature. An unchanged move or rename is neutral. Another identical declaration, a change from active to skipped or focused, and a swap from `skip` to `only` each produce a new-side finding. Moving code from outside the test-file scope into it can introduce a test declaration.
- Emit a separate `test-selection` gate entry. An introduced declaration yields `FAIL` and exit 1, with its path, new-side line and modifier in the details. Use the existing evidence bounds. A clean comparison passes this entry. The existing removed-expectation advisory still runs and keeps its current evidence and exit 2 behavior when it is the only issue.

### Changes required

- **`scripts/gate.mjs`** — Feed the new comparison from the existing changed-file list and merge base. Use the same target as `run`, including new files, deleted files, untracked test files, and committed `--head` comparisons. A deletion contributes only old occurrences. A new file contributes only new occurrences. Use the existing fixed-argument Git wrapper and read only regular repository test source. Validate checkout paths as regular files within the worktree without following a symlink at the test path or in its ancestors. For committed snapshots, verify the selected tree entry is a regular blob before reading it from that commit. Reject symlinks and other non-regular entries without reading their content or targets. An unreadable or unsupported regular snapshot yields a visible `FAIL test-selection` with its path, snapshot side and reason, never an empty declaration count. Only a side absent by design contributes zero occurrences. Preserve the exact worktree root from Git, removing only the output’s terminating LF. Load the repository’s pinned TypeScript lazily at the first changed-test comparison and provide a fail-closed diagnostic with the install prerequisite when it is unavailable. Parse source by extension as JS, TS, or TSX, visit direct registration AST nodes, and derive declaration identity and source positions from the AST. Keep the S-49 walker and fallback unchanged. A recoverable unbalanced ordinary assertion remains with that fallback when selection declarations are complete. An unsupported lexical region or incomplete skip or focus declaration fails the selection check.
- **`scripts/gate.test.mjs`** — Add synthetic gate-level regressions. Use the existing `gateIn` and history helpers for working-tree and committed comparisons. Preserve all existing test assertions and fixtures, including the S-49 recoverable assertion exit 2.
- **`.github/workflows/ci.yml`** — Add the same pnpm setup used by the existing jobs to the gate job before Node setup, then `pnpm install --frozen-lockfile --ignore-scripts` before `node scripts/gate-ci.mjs`. Retain the gate job’s permissions, event triggers, concurrency, checkout and exit policy. The independent audit, project check, build, and platform jobs keep their own commands.
- **`REVIEW.md`** — Record `pnpm install --frozen-lockfile --ignore-scripts` as sufficient preparation to run the local comparison for changed tests. Local comparisons without changed tests can run without an install.

### Automated verification

- Run targeted regressions against the S-49 gate first. Reproduce exit 0 for an otherwise passing change that only adds `test.skip` or `test.only`. With K4, require `FAIL test-selection`, exit 1 and the correct new-side file and line for both.
- Cover introduction in a wholly new untracked test file, an already tracked test, and a committed `--head` comparison in a checkout with unrelated working-tree contents. Cover changing `it` and `describe`, same-line and multiline modifier chains, and at least one `.each` registration for an array/call argument and one tagged table. Confirm a parameterized entry yields one declaration finding independent of its row count.
- Verify comments, quoted and raw template snippets, regex literals, `skipIf`/`runIf`, runtime `t.skip`, method names on other objects, references without calls, and non-test files yield no selection finding. Exercise executable template interpolation separately. Check a preserved existing occurrence, removal, an unchanged move across test paths, a copied duplicate with its added line, and two independent declarations sharing a title. Preserve the S-49 assertions covering within-test moves and parameter-table edits.
- Add `.tsx` cases with source-like JSX child text and quoted attributes, a real modifier call inside `{...}`, and a `test.only` registration immediately after nested JSX and fragment closing tags. Include TypeScript generic declarations/calls and `<`/`>` comparisons in the same source to verify they neither hide the real call nor create a false diagnostic. Include a valid defaulted TSX generic such as `<T = string,>`, a typed `test.skip.each<{value: number}>`, and regex literals containing source-like skip/focus text after a declaration, `for ... of`, and `if (flag)`. Keep ordinary division as a near miss. A real declaration after a `//` comment must remain visible for CR-only, CRLF, U+2028 and U+2029 separators. Include a working checkout path with a trailing space.
- Exercise snapshot failures in synthetic worktrees and committed comparisons. Cover an unsupported regular test snapshot in each mode, a deterministic checkout read failure without relying on process privilege, and a symlink or other non-regular entry on each comparison path. Assert exit 1 and a path-and-side diagnostic. Use a harmless synthetic target to verify a symlink is rejected without scanning the target. Cover a tracked deletion separately to show a legitimately absent side stays neutral. Keep checkout and committed fixtures distinct so an explicit `--head` run proves it reads only the selected object.
- Reproduce the review cases with the initial K4 lexer and verify them with the AST implementation. Verify a docs-only local comparison runs without the TypeScript install and a comparison with changed tests gives a clear failure when TypeScript is missing. Validate workflow YAML and gate step order. Run `node --test scripts/gate.test.mjs` and `pnpm check`. Run `node scripts/gate.mjs --base main --plan context/changes/gate-test-selection/plan.md --run-check` and `node scripts/gate.mjs --base 8597067d46ed73475476251f4c7289243fd9eb98 --plan context/changes/gate-test-selection/plan.md`. The main-relative gate includes S-49 until it lands on main and may reproduce its recorded `removed-expectations` advisory. The direct-base comparison isolates K4. No newly introduced selection findings are expected in either phase gate.

### Scope for review

K4 covers direct dot-member skip/focus declarations. Literal or computed options, aliases and import resolution, dynamically composed or computed member access, `.todo` and legacy skip/focus names are outside this phase. The JSX, regex and snapshot cases above are acceptance criteria for the AST selection. Unsupported selected syntax fails the gate with a path-and-side diagnostic. Keep the Node entry point and use the TypeScript version already pinned by the lockfile. The K4 scanner, regressions, gate job setup, local prerequisite documentation and context are the implementation scope. The additional exact allow patterns below account for inherited S-49 files in the main-relative comparison.

```gate
allow: ^scripts/gate(\.test)?\.mjs$
allow: ^context/changes/gate-test-selection/
allow: ^\.github/workflows/(ci|release)\.yml$
allow: ^(REVIEW\.md|eslint\.config\.mjs|turbo\.json)$
allow: ^packages/cli/src/gate\.test\.ts$
allow: ^scripts/gate-ci\.mjs$
allow: ^context/changes/gate-integrity/(change|plan|plan-brief(-phase-3)?)\.md$
allow: ^context/changes/gate-integrity/reviews/(findings|impl-review-phase-3|rollout)\.md$
labels: none
deps: no
schema: no
```

## References

- [S-49 gate implementation plan](../gate-integrity/plan.md)
- [S-49 gate tests](../../../scripts/gate.test.mjs)
- [Review process](../../../REVIEW.md)

## Progress

### Phase 1: Reject added skip and focus declarations

#### Automated

- [x] 1.1 Reproduce the gap and add selection regressions — a626ea4
- [x] 1.2 Detect newly introduced skip and focus declarations in the gate — a626ea4
- [x] 1.3 Run focused tests, the project check and both phase gates — a626ea4
