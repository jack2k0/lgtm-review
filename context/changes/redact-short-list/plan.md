# Short values in lists under a secret key

## Cause

Two independent paths in `packages/core/src/redact.ts`:

1. **Block lists.** `redactNextLine` tests each `- item` with `isStrictValue`, which rejects everything shorter than 8 characters and needs both letter cases or 16 characters. `hunter2` never qualifies.
2. **Flow lists and JSON arrays.** No pass reads the items. `redactAssignRegions` takes `[hunter2` as the value, `isNonLiteral` sees the bracket and treats it as code, and the scan moves on. `redactNextLine` only handles `-` items, so an array that spans lines is missed too.

## Phase 1 — One item rule, two readers

Write the failing tests first and show them red on the old code.

### Item rule

An item under a key that satisfies `isSecretKey` is hidden when it is not already a placeholder and one of these holds:

- `isStrictValue` accepts it (as today) or it starts with a known token prefix and has at least 8 characters;
- it is a short mixed value: 4 or more characters from `A-Za-z0-9!@#$%^&*+=~`, at least one letter and one digit, and it is not a reference (`isReference`), an SQL type (`PASSWORD_SQL_TYPE`) or a hash name (`PASSWORD_HASH_NAME`). Values with `-`, `_`, `.` or `/` do not take this path, so `gpt-4o-mini` and `config/db1.yml` stay readable, as existing tests require.

Under a plural `tokens` key (`TOKENS_KEY`) the rule stays `isTokenListValue`, in block and in flow lists, so `tokens: [12, 40]` stays readable.

In a flow list or JSON array only, a **quoted** item under a password-like key (`PASSWORD_KEY`, also with a plural `s`, keeping the path exemption of `pwd`) is hidden when it has 3 or more characters and is not `isNonLiteralQuotedSecret`. This matches `"password": "swordfish"` today. Unquoted letters-only items stay readable everywhere, because existing tests keep `password:\n- Important` and `password:\r\n      [one, two]`. They are a documented gap.

### Readers

1. `redactNextLine`: use the item rule for `-` items. The path exemption of `pwd` does not apply here: whatever `isStrictValue` hid before stays hidden. Everything else in that loop (indent, quotes, comments, glued items, CRLF, empty quotes) stays as it is.
2. A new pass for `[` after a secret or `tokens` key, with or without key quotes, separator `:`, `=` or `:=`, and optional whitespace or one line break before `[`. It runs in `redactOnce` right after `redactAssignRegions`, so vendor tokens and URL credentials keep their specific markers. Only the inner value is replaced with `[redacted:secret]`: quotes, commas, comments, indentation and line breaks stay, and the line count never changes, because the exported diff aligns rows by line.
   - **Quoted items** respect escapes and never cross a line end. An item without a closing quote is tested and hidden up to the end of its line, keeps its opening quote, and ends the walk there.
   - **Unquoted items** stop at `,`, `]`, a line end or a `#` comment that follows whitespace. An item that is not a plain value (whitespace inside, an expression, a template) stays, so `password = [x for x in items]` stays, but the walk goes on: skip to the next `,` or `]` at the same depth or to the line end, respecting quotes, and test the later items. A leading YAML `!tag` or `&anchor` is skipped before the item is tested. `//` and `/* */` are comments where an item may start or after an item.
   - **Across lines** the list continues to the next line that is not blank or a comment only after `[` or `,`, or when that line starts with `]` or `,`. Otherwise an unclosed list ends at that line, so later lines and later lists are still scanned. End of text ends the walk, so truncated lists are covered.
   - **Markers** (`WHOLE_REDACTION_MARKER` of any kind) are finished placeholders, directly after the key and as items at any depth (`passwords: [[redacted:secret]]`). They are never entered as a list. Redacting twice gives the same text and count 0.
   - **Objects** inside a list are not hidden as a whole; the existing passes handle their assignments. A secret or `tokens` list inside an object is still found (`{"secrets": [{"passwords": ["hunter2"]}]}`). Scalars in a directly nested array follow the rule of the outer key. A secret list inside a skipped string or expression is found too, whatever encloses it: `secrets: ['passwords: [hunter2]']` behaves like `note: ['passwords: [hunter2]']`.
   - The walk is one linear pass (one loop with an explicit stack, no recursion, no rescan), also for many unclosed `password: [` heads.

### Tests

- `redact.test.ts`: `hunter2`, `s3cr3t`, `abc123`, `Tr0ub4d` and `password123X` under `password`, `passwords`, `secrets` and `api_keys`, each as a block item (plain, quoted, with a comment, CRLF), a flow list, a one-line and a multi-line JSON array, an escaped JSON string (`{\"passwords\": [\"hunter2\"]}`), a truncated list, and a list cut inside a quoted item (`passwords: ["hunter2", "s3cr3t`). Also `"passwords": ["swordfish"]`, a secret list inside an object item, `passwords: [hunter2\nmode: safe` (the second line stays) and `tokens: [12\npasswords: ["hunter2"]`. Assert the exact output, not only the missing value.
- Readable and unchanged: `tokens: [12, 40]`, `keys: [name, id]`, `"keys": ["name", "id"]`, `secrets: [inherit]`, `secrets: ["DB_PASSWORD", "API_KEY"]`, `passwords: []`, `password: [string, string]`, `secrets: [${{ secrets.X }}]`, `max_tokens: [1024, 2048]`, `tokens:\n  - 12`, `keys:\n  - name`, `password: [redacted:secret]`, `passwords: [[redacted:github-token]]`, `password = [x for x in items]`, and all existing list rows.
- Text after the list is still scanned: `passwords: [hunter2], token: abc123def` hides both.
- `redact.perf.test.ts`: a long list and many unclosed heads stay linear. 100,000 nested levels of `[` and of `{"a":` do not throw.
- `packages/cli/src/export-yaml.test.ts`: synthetic Edit records whose diff adds, removes and keeps list items, for a block list, a flow list and a multi-line JSON array. The final HTML must not contain the values, and neighbouring ordinary rows must be intact.

### Documentation

`packages/cli/README.md`, redaction section: lists under a secret key are covered; known gaps are unquoted letters-only words in a list, letters-only words in a YAML block list, secrets written in prose ("the password is hunter2"), and items of a YAML block list after a comment or blank line.

## Out of scope

Secrets in prose, a key line outside the diff hunk, keys that are not secret keys today, restructuring `redact.ts`, `export-html.ts`, `schema.ts`, goldens and labels.

## Acceptance

- The short block items and all flow-list and JSON-array items fail on `e75f5de` and pass after the change. The readable rows pass before and after. No existing expectation changes.
- The final HTML export of the synthetic diffs contains none of the values.
- `pnpm check` passes, including the performance suite.

```gate
allow: ^packages/core/src/redact\.ts$
allow: ^packages/core/src/redact(\.perf)?\.test\.ts$
allow: ^packages/cli/src/export-yaml\.test\.ts$
allow: ^packages/cli/README\.md$
allow: ^context/changes/redact-short-list/
deps: no
schema: no
```
