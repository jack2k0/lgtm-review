# redact-ansi-quotes (S-56) Research

Read-only. Measured on `packages/core/dist` (built from main) with synthetic inputs; scratch scripts live outside the repo. Roadmap row `context/foundation/roadmap.md:496`, note `:514`; review rows R8/R9 in `docs/review-2026-12-01.md:24` (R8; the R9 row text is not found by that grep, see Q6). Line numbers in the roadmap note have drifted; current ones below.

## Q1. R8: ANSI-wrapped secrets

### Where things live
- `ANSI_RE` is `packages/core/src/play.ts:35` (`ESC` + `[...final` CSI, or `ESC ]...BEL|ESC\` OSC; complete sequences only). Private; `stripAnsi` `play.ts:37`; only use `play.ts:249` (check excerpt, display only, no redaction; the web/server path `server.ts` has no `redact` call, read-only 127.0.0.1).
- `stripDroppedControls` `packages/cli/src/export-html.ts:48` (regex `:46` includes `\u001b`, so ESC is deleted but `[31m` / `]8;;url` residue stays). Call sites: `export-html.ts:57` (escapeHtml, after redact), `:114` (`red`), `:132` (promptTitle), `summary.ts:32,38,43`, `format.ts:119-121`.
- `redact()` `packages/core/src/redact.ts:1915`; `NB` lookbehind `:112` (`(?<![A-Za-z0-9_-])`) is what the residue breaks.
- `--json`: `format.ts:47-87` `redactAnalysis` -> `redactKeepBreaks` (`:64`); NO control or ANSI stripping at all. LLM input: `packages/core/src/llm-input.ts:114-118` `pushField` -> `redactKeepBreaks`; no stripping. LLM title `cli/src/llm.ts:243` plain `redact`.

### Current behaviour (T = a `ghp_` + 36-char body, E = ESC)
Today's pipeline per path = `stripDroppedControls` then redact (export, summary, list); redact only (json, llm-input).
| input | after strip-controls + redact (export/summary/list) | json / llm-input (ESC kept) |
|---|---|---|
| `E[31m T E[0m` | `[[redacted:high-entropy][0m` (caught by entropy luck, label wrong) | LEAKS: `E[31mghp_...` unchanged for the plain redact() |
| `password=E[1mhunter2E[0m` | LEAKS (`password=[1mhunter2[0m`) | LEAKS |
| `E[31mAKIA...EXAMPLE E[0m` | LEAKS | LEAKS |
| `E[1mBearer abc...E[0m` | `Bearer [redacted:secret]`, ok | ok |
| OSC 8 `E]8;;http://x BEL T E]8;;BEL` | LEAKS (`]8;;http://xghp_...`: `x` before `g` defeats `NB`) | redacted (BEL not a word char) |
| split `T[:10] E[0m T[10:]` | LEAKS (`ghp_A1b2C3[0md4E5...`) | LEAKS |
play: not a leak by itself (display only, input never redacted by design; same trust as the rest of the web UI). R8 row in the review says export/summary/json: confirmed, plus llm-input and `--list` residue.

### Proposed fix (verified by emulation)
Strip complete CSI/OSC, then controls, then redact. Emulated on all rows above: every one becomes `[redacted:github-token]` / `aws-key-id` / `password=[redacted:secret]` / `Bearer [redacted:bearer]`; the split-by-CSI token redacts whole; OSC URL payload is dropped (`...tok=abc` link text -> `click`, no leak of the hidden URL).
Minimal shape (recommended):
1. Move `ANSI_RE` + `stripAnsi` from `play.ts:35-39` to a core module (e.g. `packages/core/src/ansi.ts`, or export from `redact.ts`), re-export from `index.ts` (cli imports `@lgtm/core`); `play.ts` imports it. No behaviour change there (`play.test.ts:379` keeps passing).
2. `stripDroppedControls` (`export-html.ts:48`) calls `stripAnsi` first. Covers export, summary, formatText, all in one edit; `export-html.test.ts:425` unaffected (no ESC sequences).
3. `redactAnalysis` (`format.ts:64`) and `pushField` (`llm-input.ts:117`): `stripAnsi` + control strip before redact. Note this removes colour codes from `--json` string values (excerpts); acceptable, they are display strings. `--raw` stays raw (`format.ts:119`, test `format.test.ts:320`).
Alternative (single choke point): strip inside `redact()` entry (`redact.ts:1915`) behind an `includes("\x1b")` fast check, plus (2) so the cli strip does not eat ESC first. Covers future callers and `llm.ts:243`; costs a perf look (`redact.perf.test.ts`) and changes output of bare `redact()` (colour removed). Default: do the alternative AND (2); fail closed, one place.

### Tests/goldens at risk
- No fixture or golden contains `\x1b`/`\u001b` (grep `packages/core/fixtures`: none); `packages/core/fixtures/sessions/__golden__` unaffected. ESC appears only in: `play.test.ts:379`, `check-patterns.test.ts:1164-1173` (parse-time, `check-patterns.ts:83`, unchanged: stripping happens at output only), `format.test.ts:45-49,281-322`, `e2e.test.ts:49`.
- Conflict to avoid: `format.test.ts:311` splits a token by `\u0000 \u001b \u0007 ‮ \u009b` and expects redaction. Strip only ESC-introduced sequences (as `ANSI_RE`); do NOT extend to bare C1 `\u009b` CSI, it would swallow `f6G7...` (`[0-?]*[@-~]`) and break the case. A bare ESC followed by a letter is not a sequence (left, then control-stripped), still fine.
- `format.test.ts:281-309` (CTRL string holds complete OSC + `ESC[2J`): `text`/`end` still present; passes.
- Unterminated OSC (`E]8;;T`) is not stripped by `ANSI_RE`; ESC drops, `;` precedes the token so it still redacts. Keep it that way (do not make OSC greedy to end of line: would delete visible text).

## Q2. R9: quoted value with `(` or `[`

Mechanism (not the quote regex): `scanQuoted` returns the full quoted value; `redactAssign` `redact.ts:~713-722` calls `isNonLiteral(v, true, true)` (`:685-698`). With `secretContext` the quoted-prose exemption (`:694`) is skipped, so line `:695` `if (/[([{]/.test(v)) return true` (and `:693` leading `{{|{|(`) classifies any value containing `( [ {` as code and leaves it. Same for unquoted (`password=abc(def`).
Measured (all unchanged today, i.e. LEAK): `password: "abc(def"`, `PASSWORD='p[ss]w0rd'`, `password: "abc{def"`, `password: "(abc"`, `password: "p(ss) w0rd"`, `password: "[abc]"`, `password=abc(def`.
Already safe: `"[redacted:secret]"` (`isPlaceholder :59`), `"<your-password>"` and `"${VAR}"` (`REFERENCE :671`, matched at `:690`), reference forms `$NAME`, `%s`, `<<EOF`, `<(cmd`.
Minimal fix: in `isNonLiteral`, when `quoted && secretContext`, skip the `(`/`{`/`[` rules (`:693` partly, `:695`) and keep: placeholder, stoplist, mask, `isReference`, and `{{ ... }}` template (keep `{{` branch). Pass an explicit flag from `redactAssign` only (`:719-720`, quoted branches) rather than changing semantics for the other 16 `isNonLiteral` callers (mysql `:1391`, `:1407`, `:1425`, `:1441`, `:1462`, `:1497`, `:1590`, `:1620`, `:1636`, `:1642`, `:1673`), which can follow later; list them as a known gap in the plan. Unquoted `password=abc(def` (`:724-735`): leave (shell `$(`-style and call syntax `password=getpass()` are common); decide in Q4.
Over-redaction risks: `password: "getPassword()"`, `password: "hash(pw)"`, `password: "process.env.X"` (dotted rule `:696`, unchanged), `password: "{{ secrets.x }}"` (keep exempt), `token: "[]"` / `"[...]"` (min length 3 check `:719`). Grep of existing tests found no non-redaction expectation of a quoted secret value with a bracket (`grep` over `*.test.ts` empty) but run `pnpm check` early; any failing existing expectation: stop and report, do not edit.

## Q3. Corpus rows design (rows only; no existing row edited)
- `packages/core/src/redact-corpus.test.ts` (SHAPES `:20-28`, CONTEXTS `:31+`): add a second table "ansi wrappers" crossing the existing SHAPES with wrappers: CSI colour (`E[31m s E[0m`), nested (`E[1mE[31m s E[0m E[0m`), CSI split mid-token, OSC 8 link (`E]8;;http://example.test BEL s E]8;;BEL`), and values of the form `password=E[1m s E[0m`. Assert: result has no >= 8-char body of the shape. Assemble ESC with `String.fromCharCode(27)` and secrets from fragments (fixture secret scan). These call core `redact()` directly, so they only pass under the choke-point variant; with the cli-only variant put them in the cli files.
- R9 rows (core, `redact.test.ts` or corpus): `password: "abc(def"`, `PASSWORD='p[ss]w0rd'`, `{"client_secret": "a[b(c"}`, `password: "p(ss) w0rd"`; negatives that must stay unchanged: `"[redacted:secret]"`, `"<your-password>"`, `"${VAR}"`, `"{{ secrets.db }}"`, `password: "process.env.DB_PASSWORD"`. Idempotence (`redact(redact(x)) === redact(x)`) for each.
- `packages/cli/src/redact-shapes-corpus.test.ts` (SHAPES `:30+`, drives `--summary` and `--export` of one synthetic session, `MIN_LEAK = 8`): add ANSI-wrapped lines to the line set; every line already appears as prompt, Bash command and failing result.
- `packages/cli/src/redact-outputs.test.ts` (spawn of `dist/cli.js`): one case with a prompt holding an ANSI-wrapped secret, run `--json`, `--summary`, `--list` (formatText) and assert no body leak; `--raw` keeps ESC. Each fixed bug gets a test failing on old code (AGENTS.md).
- `llm-input` row: core test of `pushField` path through `buildLlmInput` with an ANSI-wrapped token.

## Q4. Phases and open questions

Tier High (`redact`, `llm-input`, `format`, `export-html`, summary): 2 reviewers + owner push. No schema, no deps, no goldens.
- P1 (core): move `stripAnsi`; wire into `redact()` entry (variant) ; ANSI corpus rows core; `redact.perf.test.ts` run.
- P2 (cli): `stripDroppedControls` strips ANSI first; `redactAnalysis`, `pushField` strip; cli corpus + `redact-outputs` rows; README redaction note (`packages/cli/README.md` ~232-250: ANSI no longer a gap).
- P3 (core): R9 quoted-value fix in `redactAssign` + rows. Independent of P1/P2, can be one phase if small; keep separate commits.
Open questions (default in brackets, fail closed):
1. Choke point in `redact()` vs cli-only strip [both: `redact()` entry + `stripDroppedControls`].
2. Strip colours from `--json` values [yes; `--raw` keeps].
3. Bare C1 `\u009b` CSI [not stripped; conflicts with `format.test.ts:311`].
4. Unquoted `password=abc(def` and the other `isNonLiteral` callers [out of scope, listed as known gap; redact only quoted values under secret keys now].
5. Unterminated OSC [leave to control strip].
6. R9 row text in `docs/review-2026-12-01.md` (grep of `R8|R9` matched only the R8 row); the roadmap note wording was used as the spec [confirm].
