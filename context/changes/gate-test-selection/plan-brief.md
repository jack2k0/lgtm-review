# K4 test selection gate plan brief

[Full plan](plan.md)

## What and why

The S-49 gate accepted synthetic additions of `test.skip` and `test.only` while all old assertions remained. K4 makes those introductions fail the existing local and CI gate with a file and new-side line number.

## Decisions

| Area | Decision | Reason |
| --- | --- | --- |
| Gate status | Exit 1 for an introduced direct `.skip` or `.only` declaration | CI can block the change before any test runner executes. |
| Unit counted | One declaration per call site, including `.each` | An extra test declaration should be reported once, regardless of how many parameter rows it generates. |
| Baseline comparison | Match complete normalized declarations by occurrence | Existing declarations and intact moves keep their count, while duplicates add a declaration. |
| Allowed patterns | Conditional skips, runtime skips and code represented as data | Platform guards and synthetic fixture text need to keep working. |
| Snapshot handling | Read regular files from the selected checkout or commit | Unsupported or unreadable inputs fail visibly, and symlinks stay unfollowed. |
| Parser | Load the locked TypeScript AST parser when test paths change | The initial token walker misread valid generics, regex, and line endings. |

## Phase scope

Extend `scripts/gate.mjs` and add synthetic coverage in `scripts/gate.test.mjs`. The gate job installs the existing frozen dependencies with scripts disabled before invoking Node. `REVIEW.md` records the local prerequisite for comparisons that include changed tests. The S-49 assertion checks and the CI audit and build jobs keep their existing behavior.

The TypeScript AST distinguishes JSX text and quoted attributes from JavaScript expressions, TypeScript generics from JSX, and regex literals from division. Git’s exact worktree path and the parser’s line positions preserve evidence across whitespace and line endings. The planned rule covers direct static modifiers. Options objects, aliases, computed properties and `.todo` remain outside this phase.

## Verification

Reproduce the two false passes on S-49, then require exit 1 with evidence. Exercise working-tree and committed input, multi-line chains, repeated declarations, `.each` and unchanged moves. Check benign skips and fixture text, AST handling of generics, JSX, regex and CR-only comments, and failures for unsupported or non-regular snapshots in both comparison modes. Verify a checkout path ending in a space and the gate job’s frozen install order. Run `pnpm check` and compare the phase against both S-49 and `main`.
