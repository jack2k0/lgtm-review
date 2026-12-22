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

In a flow list or JSON array only, a password-like key (`PASSWORD_KEY`, also with a plural `s`) hides every item that the scalar rule would hide: 3 or more characters and not `isNonLiteral` (`isNonLiteralQuotedSecret` for quoted items). This matches `password: swordfish` today. Block lists cannot do this: existing expectations keep `password:\n- Important` readable. Letters-only words in a block list are therefore a documented gap.

### Readers

1. `redactNextLine`: use the item rule for `-` items. Everything else in that loop (indent, quotes, comments, glued items, CRLF, empty quotes) stays as it is.
2. A new pass for `[` after a secret or `tokens` key, with or without key quotes, separator `:`, `=` or `:=`, and optional whitespace or one line break before `[`. It walks the items with quotes and escapes respected, across lines, until the matching `]`. A missing `]` ends the walk at the end of the text, so truncated lists are covered. Only the inner value is replaced with `[redacted:secret]`: quotes, commas, comments, indentation and line breaks stay, and the line count never changes, because the exported diff aligns rows by line.
   - Items that are objects or nested arrays are not hidden as a whole. Their own assignments are handled by the existing passes. Scalars inside a directly nested array follow the same rule.
   - The marker itself (`password: [redacted:secret]`, `WHOLE_REDACTION_MARKER`) is not a list. Redacting twice gives the same text.
   - The total cost is linear in the text length: the scan never reads the same list twice, also for many unclosed `password: [` heads.

### Tests

- `redact.test.ts`: `hunter2`, `s3cr3t`, `abc123`, `Tr0ub4d` and `password123X` under `password`, `passwords`, `secrets` and `api_keys`, each as a block item (plain, quoted, with a comment, CRLF), a flow list, a one-line and a multi-line JSON array, an escaped JSON string (`{\"passwords\": [\"hunter2\"]}`), and a truncated list. Assert the exact output, not only the missing value.
- Readable and unchanged: `tokens: [12, 40]`, `keys: [name, id]`, `"keys": ["name", "id"]`, `secrets: [inherit]`, `secrets: ["DB_PASSWORD", "API_KEY"]`, `passwords: []`, `password: [string, string]`, `secrets: [${{ secrets.X }}]`, `max_tokens: [1024, 2048]`, `tokens:\n  - 12`, `keys:\n  - name`, `password: [redacted:secret]`, and all existing list rows.
- Text after the list is still scanned: `passwords: [hunter2], token: abc123def` hides both.
- `redact.perf.test.ts`: a long list and many unclosed heads stay linear.
- `packages/cli/src/export-yaml.test.ts` (or `export-html.test.ts` if that is where the diff helper lives): synthetic Edit records whose diff adds, removes and keeps list items, for a block list, a flow list and a multi-line JSON array. The final HTML must not contain the values, and neighbouring ordinary rows must be intact.

### Documentation

`packages/cli/README.md`, redaction section: lists under a secret key are covered; known gaps are letters-only words in a YAML block list and secrets written in prose ("the password is hunter2").

## Out of scope

Secrets in prose, a key line outside the diff hunk, keys that are not secret keys today, restructuring `redact.ts`, `export-html.ts`, `schema.ts`, goldens and labels.

## Acceptance

- The new rows fail on `e75f5de` and pass after the change; no existing expectation changes.
- The final HTML export of the synthetic diffs contains none of the values.
- `pnpm check` passes, including the performance suite.

```gate
allow: ^packages/core/src/redact\.ts$
allow: ^packages/core/src/redact(-yaml|\.perf)?\.test\.ts$
allow: ^packages/cli/src/export-(yaml|html)\.test\.ts$
allow: ^packages/cli/README\.md$
allow: ^context/changes/redact-short-list/
deps: no
schema: no
```
