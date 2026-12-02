**Verdict: APPROVE WITH CHANGES**

1. **[Blocker] Gate block omits corpus tests and uses wrong path.**
   P1 cites `packages/cli/src/redact-corpus.test.ts`; research names `packages/core/src/redact-corpus.test.ts` and `packages/cli/src/redact-shapes-corpus.test.ts`, neither allowed by `gate`.
   *Fix:* Correct P1/P2 paths and add both files to `allow:`.

2. **[High] Block-scalar walk (P3) has four edge-case bugs.**
   - *Leading blank line leaks:* `redactNextLine:1059` skips empty `fullNextLine` before the list branch (`password: |\n\n  secret` leaks). *Fix:* Run the block branch before `trimmed === ""`.
   - *Indent / list-item key / tables:* `indentCols` on `- password: |` returns `0`, wiping sibling keys; mid-line `| password: |` can misfire. *Fix:* Require line-start key (optional `- `), require `:`, and measure key indent at `m.index` (tab-expanded).
   - *Cap fails open:* Stopping at 200 lines / 8 KB leaves trailing lines unredacted. *Fix:* Because `re.lastIndex = end` is $O(n)$, drop the cap or document it as a DoS bound rather than fail-closed.
   - *Blank lines / CRLF / idempotence:* Keep blank/whitespace-only lines unredacted (`st.count` unchanged), preserve `\r\n`, stop `end` before de-indented siblings, and skip `isPlaceholder(trimmed)`.

3. **[High] `.pgpass` rule risks heavy benign over-redaction and escape leaks.**
   Five colon fields with numeric field 2 match `index.ts:42:5:err:msg`, MACs (`aa:12:bb:cc:dd:ee`), IPv6, and timestamps (`2026-12-02T09:04:42:a:b`), while naive splitting breaks on `\:` escapes and passwords containing spaces.
   *Fix:* Restrict host (hostname/IP/`*`, no `/`), port (`*` or `1..65535`, no leading zeros), handle `\:` in fields 1–4, and allow spaces in password.

4. **[High] False negatives and over-redaction in other P2 rules.**
   - *Docker `"auth"`:* `[A-Za-z0-9+/]{16,}={0,2}` leaks 9–11B creds (`admin:pass` → `YWRtaW46cGFzcw==`, 14 chars + `==`) yet hits `"auth": "basicAuthentication"`. *Fix:* Match total base64 length ≥12 (`% 4 === 0`) and require decoded `:` (or non-alpha-only).
   - *`htpasswd`:* Handle `-nb`/`-bn` (2nd operand), `-C <cost>` (consumes an arg), and quoted passwords.
   - *`ldap*`:* Handle `-w<pw>`, quotes, `ldappasswd -s`/`-a`; bound flag scan (`[^;\n|&]{0,300}`) for linear perf.
   - *`?key=`:* Run after `TOKEN_PATTERNS` (protects `redact.test.ts:65`), match `?KEY=`, allow `=` in values, and handle `&amp;key=` / `\u0026key=`.

5. **[Medium] P4 realpath & P5 stripping scope.**
   - *P4:* Plumb `repoDirs` into `api.ts` (avoid logical `--dir` leaks in server mode) and worktree `f.root`; merge with `repoDir` longest-first, deduped.
   - *P5:* Run `stripDroppedControls` *before* redaction (blocking NUL/ESC split-token bypass) on all untrusted `formatText` fields, before `paint`.

6. **[Medium] Missing tests.**
   Add: P3 leading/inner blanks, CRLF, tabs, `- password: |` + sibling, flat+keepBreaks, idempotence; P2 benign negatives (`file:line:col`, MAC, timestamp, `grep -w`); P4 symlink across `--list`/`--json`/`--summary`/`--export`; P5 split-token + C1/bidi; P2/P3 adversarial cases in `redact.perf.test.ts`.
