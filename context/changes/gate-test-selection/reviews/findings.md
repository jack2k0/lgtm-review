# K4 implementation review

reviewers: k1, Terra

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence or reason | Caught late by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Important | scripts/gate.mjs | The first selector missed typed .each declarations and misread valid TypeScript generics resembling JSX. | k1 | Terra reproduced both cases and checked TypeScript parsing. | fixed (a626ea4) | AST and selection regressions for typed tables and JSX generic defaults. | — |
| 2 | Important | scripts/gate.mjs | The first selector interpreted regex literals after certain declarations or control-flow token boundaries as executable. | k1 | Terra independently reproduced a false match after a function declaration. | fixed (a626ea4) | Regex literals use their own AST nodes. Existing assertion fallback remains unchanged. | — |
| 3 | Important | scripts/gate.mjs | CR-only and Unicode line terminators could hide a declaration or misreport its line. | k1 | Terra reproduced the CR-only case. | fixed (a626ea4) | Regression cases for CR, CRLF and both JavaScript Unicode separators. | — |
| 4 | Important | scripts/gate.mjs | Trimming the worktree root stripped a legal trailing space. | Terra | k1 reproduced the failure with the actual gate in a synthetic checkout. | fixed (a626ea4) | Keep all whitespace except Git's final LF in the checkout path. | — |
| 5 | Nit | scripts/gate.test.mjs | The copied missing-parser test could skip execution under the default macOS temp alias. | k1 | The orchestrator reran the control in the default temp environment after canonicalizing the copy path. | fixed (a626ea4) | The docs comparison now asserts its gate verdict and the changed-test comparison requires a clear failure. | — |
