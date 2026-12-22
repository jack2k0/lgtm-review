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

1. **Block lists.** `redactNextLine` does not change at all. A second scan on finished text, next to `redactSecretLists`, reads the `- item` lines under a secret key and hides what the item rule accepts. It follows the same indent, quote, comment, glued-item and CRLF rules as `redactNextLine`; share its line reader if that needs no change in behaviour there. The path exemption of `pwd` does not apply here.
   So every existing pass stays exactly as on main, and the whole change is one step after the finished result.
2. A new pass for flow lists and JSON arrays, `redactSecretLists`. It works on **finished text**: everything `redact` does on main (rounds, entropy, decoding, line-by-line reconstruction, the ANSI union) runs first and unchanged, and the scan then reads the result. A value that main hides is therefore hidden before the scan starts, and the scan cannot take its context away. If the scan changed something, rules and scan repeat until nothing changes, which can only add redactions. It is not called from `redactOnce`, `redactStable` or the decode loops.
   - `redactThenFlat` and `redactKeepBreaks` follow the same order: the old passes first, the choice between kept and flattened text exactly as on main (by the counts of the old rules), the scan on the chosen text last.
   - **Flattened text.** A block list has no lines any more after flattening, so both readers run on the text with line breaks and their spans are carried over **by position**, never by value: a span maps through the whitespace collapse to the flattened text before the second round of rules; the result of those rules is that text with markers in place of some stretches, so its literal pieces are aligned one after another, from left to right, and only the parts of a span that lie in an aligned piece are hidden. A piece that cannot be aligned stays as the old rules left it. This can only add redactions and never touches the same word elsewhere. The flow reader still runs on the flattened text afterwards, which keeps the function stable on a second call.
   - Because decoding has finished, the scan reads escaped spellings itself: key quotes and item quotes may carry backslashes (`\"`, any depth), and the backslashes stay in the output. Literal `\n`, `\r` and `\t` inside a list are whitespace: they end a token and leave "direct" alone. A trailing backslash of an unclosed token does not belong to its value.
   It does not parse the language: inside the region of a secret list it tests every token.
   - **Head.** Every `[` whose left side is a secret or `tokens` key: with or without key quotes (also escaped ones), separator `:`, `=` or `:=`, optional whitespace or one line break before `[`. A head counts wherever it stands: in a string, a comment, an expression or another list.
   - **Region.** One forward loop with an explicit stack of open brackets; no recursion and no rescan. `[` pushes: the rule of its own key if it is a head, otherwise the rule it inherits. `]` pops, and the region ends when the outermost list closes. The region also ends at a line end, unless the list clearly goes on: the line without a trailing comment (`#`, `//` or `/* … */` after whitespace) is empty or ends in one of `, [ { ( : = + |`, or the next line that is not blank starts with one of `] } ) ,`. Lines inside an open `/* … */` also go on, found in one forward pass; a line that is only a comment is skipped when the next line is inspected. So `passwords: [hunter2` followed by `mode: safe` ends at its line, and a pretty-printed object inside a list does not end it. After the region the scan goes on, so later lists are always found.
   - **Tokens.** A quote opens a quoted token only at a token start (after whitespace or one of `[ ( { , : = + > !`), and only when it closes on the same line; an unclosed one runs to the line end and is tested. A quoted token without whitespace and brackets is tested as one value. Any other quoted text is entered: its words are tested, and brackets opened inside it are dropped again at its closing quote. A bare token is a run without whitespace, quotes, commas and brackets. YAML tags (`!!str`), anchors (`&a`) and aliases (`*a`) are bare tokens of their own, so the value after them is tested normally. Words of a comment are tested too, but a comment (`#` or `//` to the line end, `/* … */`) after `[`, `,` or a line start does not end "direct", so `#` opens a comment only at a line start or after whitespace (`[#fff]` is a value), and `// staging` before `"swordfish"` changes nothing. A backtick is a quote like `"` and `'`. A direct quoted item under a password-like key that has brackets but no whitespace is tested whole first (`"aB3(dE5)fG7"`).
   - **Keys stay.** A token followed by optional whitespace and `:`, `=>` or `=` is a key inside the list, not an item, and is not hidden here, unless the token before it is `?` (a ternary branch). Its value is tested like any token.
   - **Rule.** Strong and short mixed values are hidden in any position. A reference is not a value: a bare member access (`process.env.API_KEY_1`, `config.key2`), `$NAME1`, `${NAME1}` and a quoted subscript of a member access (`os.environ["KEY1"]`, `row["salt"]`) stay readable, as they do for a scalar. The letters-only rule for quoted values under a password-like key applies only to a direct item: the token before it is `[`, `,`, a tag or an anchor, and the token after it is `,`, `]`, a comment or a line end. A password-like key is any secret key whose last word is `pass`, `password`, `passwd`, `passphrase` or `pwd`, with an optional plural `s`, so `DB_PASSWORDS` and `userPassword` are covered.
   - **Markers** of any kind are one token, are never entered and never hidden again. Redacting twice gives the same text and count 0.
   - Only the value is replaced; quotes, commas, comments, indentation and line breaks stay, and the line count never changes.

### Tests

- `redact.test.ts`: `hunter2`, `s3cr3t`, `abc123`, `Tr0ub4d` and `password123X` under `password`, `passwords`, `secrets` and `api_keys`, each as a block item (plain, quoted, with a comment, CRLF), a flow list, a one-line and a multi-line JSON array, an escaped JSON string (`{\"passwords\": [\"hunter2\"]}`), a truncated list, and a list cut inside a quoted item (`passwords: ["hunter2", "s3cr3t`). Also `"passwords": ["swordfish"]`, a secret list inside an object item, `passwords: [hunter2\nmode: safe` (the second line stays) and `tokens: [12\npasswords: ["hunter2"]`. Assert the exact output, not only the missing value.
- Readable and unchanged: `tokens: [12, 40]`, `keys: [name, id]`, `"keys": ["name", "id"]`, `secrets: [inherit]`, `secrets: ["DB_PASSWORD", "API_KEY"]`, `passwords: []`, `password: [string, string]`, `secrets: [${{ secrets.X }}]`, `max_tokens: [1024, 2048]`, `tokens:\n  - 12`, `keys:\n  - name`, `password: [redacted:secret]`, `passwords: [[redacted:github-token]]`, `password = [x for x in items]`, and all existing list rows.
- Regressions against main: `passwords = ['db_password' => 'swordfish']`, `secrets = ['password1' => 'swordfish']` (single, double, multi-line), and the `pwd` block items. For a list of about 200 generated inputs of these shapes, every value that main hides is hidden.
- Round 2 inputs: `secrets: [/*.pem]` followed by `passwords: ["hunter2"]`; `passwords: [!!str "hunter2", &a "s3cr3t"]`; a pretty-printed object and a multi-line call before `"hunter2"`; `secrets: ["use tokens: [12", "hunter2"]`; a commented-out secret list inside a secret list; `passwords: [don't use, hunter2]`; `"db_password": ["swordfish"]`.
- Text after the list is still scanned: `passwords: [hunter2], token: abc123def` hides both.
- `redact.perf.test.ts`: a long list and many unclosed heads stay linear. Repeated literal `\n` in flattened text and unclosed heads on consecutive comment lines stay linear. Many ` #` or ` //` on a line with U+2028 stay linear (no `.*$` over the line). 100,000 nested levels of `[` and of `{"a":` do not throw.
- `packages/cli/src/export-yaml.test.ts`: synthetic Edit records whose diff adds, removes and keeps list items, for a block list, a flow list and a multi-line JSON array. The final HTML must not contain the values, and neighbouring ordinary rows must be intact.

- Every exact-output row runs through `redact`, `redactThenFlat` and `redactKeepBreaks`. The differential test compares all three with the old rules, which now equal main, and its inputs contain block lists followed by a `keys:` or `key` value and by XML tags.

### Documentation

`packages/cli/README.md`, redaction section: lists under a secret key are covered; known gaps are unquoted letters-only words in a list, typed declarations and subscript keys (`const passwords: string[] = [...]`, `config["passwords"] = [...]`), quoted phrases with spaces, letters-only words in a YAML block list, secrets written in prose ("the password is hunter2"), and items of a YAML block list after a comment or blank line.

## History

Two review rounds on a structural walker (items, objects, comments, expressions as separate states) ended with new Important findings, one of them a value that main hides and the change showed. The reader was rewritten as a token scan that runs last, instead of patched a third time. The first version of the scan ran inside `redactOnce`; its review found rare inputs where it removed the context of the entropy rule or of a later round, so it moved behind the finished result. The next review showed the same effect for the short rule in block lists, which still ran inside the old rules; it moved as well.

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
