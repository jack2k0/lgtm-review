# Close a list from a line comment only in flattened text

## Cause

Since `325e578` a `]` inside a line comment closes the list when the text has no line break, because in flattened text the comment has no end. The test for "flattened" is too wide:

- Text on one line can hold literal `\n` escapes (JSON inside JSON). There the comment does end, so the bracket belongs to it and the items after it are still in the list.
- `redact` never flattens, but the rule applied to it as well.
- After such a bracket the comment stayed open, so a later block comment was not seen as one and its `]` closed the outer list.

## Phase 1

- The rule applies only when the caller works on flattened text (`redactThenFlat`, `redactKeepBreaks`), the text has no line break, and no literal `\n`, `\r` or `\t` follows the bracket.
- A bracket that closes a list opened outside the line comment also ends the comment.
- Everything else stays, also the rows of `325e578`.

Accepted: a list head that matches only after flattening (a blank line before `[`) with a bracket in a comment, and an unclosed quote inside a comment, which hides too much.

## Acceptance

- The new rows fail on the old code; no existing expectation changes; `pnpm check` passes.
- Fuzz: no value that `a5350c4` (before `redact-short-list`) hides becomes visible.
- Against `81758b7` some generated inputs show a value again: a list head written inside a line comment of another list. There `81758b7` hid it only because the bracket had wrongly closed the outer list. The commit before `325e578` gives the same result as this change.

```gate
allow: ^packages/core/src/redact(\.test)?\.ts$
allow: ^context/changes/redact-flat-comment/
deps: no
schema: no
```
