# redact-after-collapse (S-46) research

Read-only, main at 2bdb5a6 (origin/main is 45c825b; local is ahead, not behind). All file:line re-located (roadmap lines drifted). Probes ran against `packages/core/dist` and `packages/cli/dist` (rebuilt) on a synthetic session in the scratchpad; no real logs. Roadmap: `context/foundation/roadmap.md:456` (S-46), `:504` (R12 = M1), `docs/review-2026-11-17.md:21`.

## 0. Key finding: swapping the order is not enough

Probe `redact(flat(x))` vs `flat(redact(x))` vs the two-pass `redact(flat(redact(x)))`:

| input | `flat(redact(x))` | `redact(flat(x))` (today) |
|---|---|---|
| YAML list under `api_keys:` | hides item 1 | leaks item 1 |
| table column `password` / `api_key` | hides cells | leaks cells |
| PEM block | placeholder + `[redacted]` per line | one placeholder |
| `Authorization:\nBearer …` | `[redacted:bearer]` | `[redacted:auth-header]` (label only) |
| `password:\nhunter2` (short) | LEAKS | hides |
| pretty JSON `"password":\n "X"` | LEAKS | hides |
| `run --password\nX` | LEAKS | hides |
| `curl -H 'X-Api-Key:\nX'` | LEAKS (quote lost) | hides |
| `password: ""\nX` | hides | leaks |

So flat-first catches single-line rules that a newline breaks (flag value on the next line, pretty JSON), and redact-first catches newline rules. Redact-first alone would regress `--summary` for the first group. Safe order: `redact(flat(redact(x)))` (verified: all rows above hidden, except the second YAML item, see §2). Placeholders survive a second pass (`redact("a [redacted:secret] b")` is unchanged; the module doc promises idempotence, `redact.ts:5`).

## 1. Sites that collapse before redaction or before a cut

Two classes. (a) Core stores an already flat string; every consumer then redacts a flat string, so the order is wrong in all outputs. (b) A consumer flattens before it redacts.

| # | site (file:line) | what | order today | outputs affected |
|---|---|---|---|---|
| 1 | `analyze.ts:1167` `oneLine(first.text, TITLE_MAX)` | session title | flat, then cut, never redacted in core | `--summary` h1 (`summary.ts:145`), `--list` header (`format.ts:127`), `--json` `title`, export h1/`<title>` (`export-html.ts:284`), API list |
| 2 | `steps.ts:71-74` `oneLine` (cut `cutForDisplay(t,max,"",Infinity)`) | all step text | flat then cut | callers below |
| 2a | `analyze.ts:826,829` | action `target` (command, hint) | flat | steps.json, export, LLM input (`step.title`) |
| 2b | `steps.ts:126-133` `summaryOf`, `:146` `checkTitle`, `:273` check command | action summary, step title, check command | flat | export `<code>`, LLM input, play |
| 2c | `analyze.ts:333` `failureOutput`, `:933` excerpt, `:1104` `byLabel` | check reason, excerpt, agent label | flat | `reason` in `--list`/`--json`/export (`export-html.ts:248`) |
| 3 | `parse.ts:310-311` slash args `replace(/\s+/g," ")` then `cutText` | prompt text of `/cmd args` | flat at parse; `text` stored flat | every prompt-text consumer |
| 4 | `parse.ts:317` `hintOf` flat then `cutText` | `hint` (pattern/url/query/description/path; first present key wins) | flat | target 2a |
| 5 | `summary.ts:68` `summaryTitle` `shorten(red(flat(text)))` | prompt title | flat, redact, cut | `--summary` (leaks, R12) |
| 6 | `summary.ts:83,88` `summaryReason` `red(flat(...))` | label / reason | flat, redact | `--summary` (reason is already flat from 2c) |
| 7 | `summary.ts:145` `red(flat(s.title))` | session title | flat (from 1) | `--summary` |
| 8 | `summary.ts:46,51` `mdText`/`mdCode` `flat(s)` | final escaping | after `red` at every call (`:102,128,129`) | correct order, keep |
| 9 | `format.ts:21-24` `oneLine`; `:127,132` `oneLine(red(x))` | `--list` | redact, then flat: correct for raw prompt text, wrong for the flat title (1) and reason (2c) | `--list` |
| 10 | `play.ts:41-44` `oneLine`, `:167..262` | captions | input already flat (2b); play is never redacted (no `redact` import; `api.ts` playRoute and web have no redaction) | local UI only |
| 11 | `llm-input.ts:111-117` `pushField` | LLM input | redact on the raw normalized field (correct); but `step.title` is flat from 2 | `condenseForTitle` (`:138`) |
| 12 | `export-html.ts:113-121,130,163,170-173,179` | export | `t()` redacts one raw string, no flat; correct for raw `p.text` and command (`check.command` keeps newlines, `analyze.ts:929` `command: use.input.command`), wrong for flat stored fields (1,2,3,4) | export |
| 13 | `hints.ts` | none (no `flat`/`oneLine`; `h.path` goes through `mdCode(red(...))`) | ok | - |

Raw multi-line stored today (fine as input): `PromptAnalysis.text` (`parse.ts:573` `blocksText(...,"\n")`, cut 200), Bash `command` (`cutCommand`, 4000), `check.command`, `failureExcerpt` (`steps.ts:118`, 2 lines kept).

Verified leaks (synthetic session: first prompt `rotate keys\napi_keys:\n  - Hunter2Xyz9Qk\n…`, Bash `cat <<EOF\napi_keys:\n  - Hunter2Xyz9Qk\nEOF`):
- `--summary`: h1, table row and `### Prompt 1` heading contain `Hunter2Xyz9Qk` (site 5, 7).
- `--list` line 1 and `--json` `"title"`: leak (site 1). The prompt row `--list` line 3 is redacted (site 9 correct) but the second list item leaks (§2).
- `--export`: `<h1>` and the Bash step `<code>cat &lt;&lt;EOF api_keys: - Hunter2Xyz9Qk EOF</code>` leak (sites 1, 2a/2b). Prompt text rows are redacted.
- `--json` prompt `text`: raw and redacted (item 1 only).

Cut order. Where `oneLine` cuts (flat then `cutForDisplay`), the cut comes before the render-time redaction; S-45/S-55 `trimPartialSecret`/`dropTokenTail` (`redact.ts:540`, `:612`, `:652`) make that safe for partial tokens but not for newline rules. After the change a cut must come after the redaction (placeholders are short). `parse.ts` raw cuts (`cutText`, `:203`) stay before: they bound storage and are protected by S-45/S-55; no change.

## 2. Multi-line rules in `redact.ts` and their tests

| rule | file:line | shape |
|---|---|---|
| `redactPem` | `redact.ts:68` | PEM block; `\n[redacted]` per line (`:99`) |
| `redactNextLine` | `:1007` (regex `:1009`) | secret/authorization key, value on the next line; list item `- v` (`:1049`), empty-quote then value (`:1085`), `Basic|Bearer` scheme line |
| `redactSecretTableCells` | `:1140` | markdown table, secret / password column (splits on `\n`) |
| `redactNetrc` | `:1320` (regex `[ \t\r\n]`) | `machine … login … password` across lines |
| `ENV_LINE` / `redactEnvLines` | `:1445`, `:1455` | `^…=value$` with `gm` (env-file mode, `export K=v` lines) |
| `quotedRunEnd`, `scanQuoted`, `AUTH_HEADER` | `:196`, `:797`, `:148` | stop at a newline: the line break is part of the rule |
| `hasSecretContext` | `:1574` | looks back only to the last `\n` (flat widens the context: fails closed) |
| `redactDecodedLines` | `:1725` | line-by-line decode loop |

Tests: next-line, list and table rows in `core/src/redact.test.ts:1229` (`password=\nnext line of prose`), `:1349-1352` (list items), `:1422` (password columns), `:688` (quote ends at a newline), `:328` (PEM), `:1152`; netrc in `core/src/redact-corpus.test.ts:71,175`. The corpus tests (`redact-corpus.test.ts`, `cli/src/redact-shapes-corpus.test.ts`) use single-line contexts only; no test feeds a multi-line shape through `--summary`/`--list`/`--json`/export/LLM input. `cli/src/redact-outputs.test.ts` is two single-line prompts.

Rule gaps found (probe, same in both orders, so outside the swap but inside "YAML list through every output"): `redactNextLine` hides only the FIRST list item (`api_keys:\n - A\n - B` leaks B); `tokens:\n - "X"` is not hidden (plural key not a secret key); a short one-case password (`hunter2`) in a table or next line is kept by design (`redact.test.ts:1423`). Pretty JSON and flag-on-next-line are S-47 rows (`roadmap.md:457`).

## 3. Goldens, labels, fixtures

- Goldens: `packages/core/fixtures/sessions/__golden__/` (59 fixtures: `*.analysis.json`, `*.diffs.json`, `*.steps.json`, `*.summary.md`; 3 `*.export.html`, 3 `*.nodiffs.export.html`, `inherited.summary.md`, `summary-no-titles.md`). Labels: `*.labels.json`, untouched.
- Scan of all fixture strings (14060; 191 with a line break or 2+ spaces) with `flat(redact(v))` vs `redact(flat(v))`: 0 differ. Only one string changes at all under `redact` (a skill base-directory text in `slash-turns.jsonl`, a `/home/user` path; it is a skill expansion, not stored). So redact-first changes no golden text. Export `(N redactions)` counters (`hints-test-edits` 18, `steps-mixed` 7, `failing-check` 4) are unaffected as no multi-line string changes; confirm by running the golden tests in the phase.
- Source shape counts (59 fixtures): first prompt multi-line 0, slash args multi-line 0, hint with whitespace 0, any multi-line prompt 9, multi-line Bash command 10. Hence: keeping newlines in stored `target`/`summary` strings would change `steps.json` of up to 10 fixtures (a plan gate with goldens would be needed): not recommended. Redacting before the flat in core changes none.
- Existing expectation in conflict: `core/src/parse.test.ts:319` (`<command-args>a\n  b` becomes `/review a b`): slash text must stay flat at parse; redact-first inside the flat step satisfies it. Also `core/src/steps.test.ts:491` (`oneLine` cut) and `summary.test.ts:172-278` (title tests) must stay green. No other conflict found.
- Perf: `redact.perf.test.ts`, `e2e.perf.test.ts`, `api.perf.test.ts` (steps run `oneLine` per action; commands up to 4000 chars). Gate the redact on a line break in the input.

## 4. Proposed helpers and cut position

Two helpers, one idea: no collapse of an unredacted multi-line string.

1. Core, in `redact.ts` (exported from `index.ts:56`): `redactThenFlat(s, opts?)` = `redact(flat(redact(s,opts).text),opts).text` with `flat = replace(/\s+/g," ").trim()`; no line break and no tab/double space in the input: single `redact` of the input (identical to today for single-line text). Used by the renderers (`summary.ts`, `format.ts`, export title cells).
2. Core storage sites (1, 2, 3, 4): `oneLine`/`hintOf`/slash args call a small `flatRedacted(s)` = if `/[\r\n  ]/.test(s)` then `flat(redact(s).text)` (default options; user/repo substitution still happens in the consumer pass) else `flat(s)`. The cut follows (`cutForDisplay(t, max, …)`), so cut after redact (S-45/S-55 rules unchanged: a cut inside a run still drops the run). Stored text stays flat: no schema change (`schema: no`), web unaffected, no golden change.
3. Consumers keep their own pass (`summary.ts:23` `redact`, `format.ts:120`, `export-html.ts:113`, `llm-input.ts:115`): second pass is the fail-closed layer and catches flat-first shapes. `summary.ts`: replace `red(flat(x))` at `:68,83,88,145` by one local `redFlat(x)` = `red(flat(red(x)))` (keeps `stripDroppedControls` in `redact`), then `shorten`. `format.ts:127,132` and `export-html.ts:130` (`promptTitle`, a one-line cell): use `redactThenFlat` so pretty-JSON-style leaks stay no worse than today's `--summary`.
4. Out of the change: `mdText`/`mdCode` (escaping, after redaction), `play.ts` (not a redacted output).

Trade-off to decide: step 2 redacts in core, so `--raw` (`cli.ts:75`, only `--list`/`--json`) shows a placeholder for a multi-line secret in the title or reason (and the local web UI in step text), because the stored string is already redacted. Alternative: store newlines raw and flatten at render only (what the roadmap sentence says); it changes up to 10 `steps.json` goldens and the web display, so it needs a gate listing goldens. Default: core redact-then-flat (smaller, fails closed).

## 5. Multi-line corpus (synthetic, new tests; no fixture or golden edited)

New `packages/cli/src/redact-multiline-corpus.test.ts`, modelled on `redact-shapes-corpus.test.ts` (same record builders, `leaks()` with MIN_LEAK 8, secrets assembled from fragments for the fixture scan). Shapes (each with 2 secrets where a list or column allows): value on the next line (`API_TOKEN=\nV`, `client_secret:\nV`), YAML list under `api_keys:`/`password:` (2 and 3 items, quoted and bare), secret table column (`| user | password |`, `| name | api_key |`), PEM block, netrc across lines, `Authorization:\nBearer V`, pretty JSON `"password":\n"V"`, `--password\nV`, env-file lines, a heredoc YAML in a Bash command.

Contexts (where the multi-line text sits), one session per shape or one session with all:
- first user prompt (title, `--list`, `--json`, `--summary` h1/row/heading, export h1/cell);
- a later prompt (prompt text row);
- slash command args (`<command-args>` multi-line);
- Bash command (heredoc), a check command (`pnpm test` with a heredoc arg) and a failing result `Exit code 1\n…` carrying the shape (excerpt, `reason`);
- Grep with only `description` set (hint, `hintOf` first-key rule) and an `Agent` `description` (`byLabel`);
- `condenseForTitle(prompt, detail, {usernames:[],repoDir})` for every prompt (LLM input, `llm-input.ts:138`).

Outputs asserted: `formatSummary` (titles on and off), `formatText` and `redactAnalysis` (`--json`, via the spawn style of `redact-outputs.test.ts`), `renderExport`, `condenseForTitle`; for play only that captions built from step text contain no secret. Assert `leaks(out, secret) == []` for each, plus a positive control (`[redacted` present) and idempotence. Unit tests in core: `redactThenFlat` (both-order rows from §0 incl. `password:\nhunter2`, pretty JSON, flag-next-line, table, list, PEM), `oneLine` with a multi-line secret, `parse` slash args/hint with a secret (`parse.test.ts:319` row unchanged). Every new row must fail on the current code (verified for the §0 and §1 shapes).

## 6. Recommended phases, open questions

Plan gate: `schema: no`, `deps: no`, no goldens listed; allow `redact(.test)?.ts`, `steps.ts`, `parse.ts`, `analyze.ts`, `index.ts`, `summary.ts`, `format.ts`, `export-html.ts` and their tests, the new corpus test, `context/changes/redact-after-collapse/`. Tier High (redact, summary, export-html, parse, analyze, steps): 2 reviewers, cross-verification. Redaction slices run one at a time (S-55 done, S-47 next).

1. Phase 1, core: `redactThenFlat` + `flatRedacted`; use in `steps.ts:71` `oneLine`, `parse.ts:310,317`; unit tests; golden tests unchanged.
2. Phase 2, renderers: `summary.ts` (4 sites), `format.ts:127,132`, `export-html.ts:130`; summary/list/json/export tests.
3. Phase 3, corpus (§5), LLM input included; `pnpm check`, gate.
4. Phase 4 (only if owner agrees): `redactNextLine` consumes every consecutive list item (rule gap in §2) with its own rows; goldens unaffected.

Open questions, defaults (fail closed):
- Q1 redact in core before flat (`--raw` shows a placeholder for a multi-line secret) vs store raw newlines (goldens gate, web impact). Default: core redact-then-flat.
- Q2 add the two-pass in `--list`/export prompt cells (closes pretty-JSON-style leaks in raw `p.text` early, overlapping S-47). Default: yes, two-pass, no new rule.
- Q3 second and later list items and `tokens:\n - "X"` (rule gaps): in S-46 phase 4 or move to S-47? Default: phase 4 here (the roadmap names "YAML list under a secret key").
- Q4 play captions and the local API are unredacted by design. Default: unchanged, note in README limits only if the owner wants.
- Q5 `meta.title`/`opts.title` (log-supplied custom title, `analyze.ts:1167`) may hold a line break: run it through `flatRedacted` too. Default: yes.
