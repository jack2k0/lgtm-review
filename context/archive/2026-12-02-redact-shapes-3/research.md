# Research: redact-shapes-3 (S-47)

Base: main `1d6b4a1`. Probes ran on `packages/core/dist` after `pnpm --filter @lgtm/core build`, synthetic inputs only. Sources: roadmap S-47 row and note (`context/foundation/roadmap.md:441,457`), `docs/review-2026-11-17.md:28-36,44` (M8, L1-L3, L7, L8, N3), archived S-46 findings row 10 (`context/archive/2026-12-02-redact-after-collapse/reviews/findings.md:16`: YAML block scalars deferred here). Roadmap line numbers have drifted; all re-located below. Tier is High (`redact`, summary, format, export): 2 reviewers + cross-verification (`REVIEW.md:24`). Redaction slices run one at a time (S-55 -> S-46 -> S-47 -> S-56, roadmap:488).

## Pipeline map (where a rule lives)

- `redactOnce` `redact.ts:1877`: PEM, URL creds, `TOKEN_PATTERNS` (`:111-130`), auth headers, cookies, `envFile` lines (`:1894`), `redactAssignRegions`, `redactNextLine` (`:1029`), table cells, `CLI_FLAG` (`:1306`), mysql, sshpass (`:1333`), curl, docker/redis flags (`:1351-1355`), netrc, xml, `=>`, env defaults, email, `replaceRepoDir` (`:1914`), HOME_* (`:1915-1917`), usernames, entropy.
- Key test: `isSecretKey` (`:464`) = `SECRET_WORD` (`:455`) minus `NOT_SECRET_SUFFIX` (`:457`). Bare `key`, `auth`, `sshpass` are not secret words.
- Output layers use `redactKeepBreaks` / `redactThenFlat` (two-pass, S-46); bare `redact()` is raw one-pass (cli `summary.ts:20` wrapper at `:151`).
- Corpora: `core/src/redact-corpus.test.ts` (context x shape), `cli/src/redact-shapes-corpus.test.ts`, `cli/src/redact-multiline-corpus.test.ts`, `core/src/redact.test.ts`, `redact.perf.test.ts` (linear-time gate for new regexes).

## 1. Shapes (M8)

All "now" results are measured. "Keep/flat" = `redactKeepBreaks` / `redactThenFlat` gave the same as plain.

| Shape | Now | Change point | Notes |
|---|---|---|---|
| `.pgpass` `h:5432:db:user:pw` | not redacted (also after flatten) | new line rule next to `redactNetrc` (`:1370`) wired in `redactOnce` after `:1904` | shape-only: 5 fields, field 2 digits or `*`, no whitespace, pw len >= 3, not placeholder/reference. Text has no path, so no file gate possible. `\:` and `\\` escapes in pw: take pw as rest of line. |
| docker `"auth": "<b64>"` | not redacted | new rule or key list in `redactAssign` path (`:711`) | add only `"auth"` with a quoted base64 value >= 16 chars (`[A-Za-z0-9+/]{16,}={0,2}`); a bare `auth` secret word would hit `auth: true`. `identitytoken`/`registrytoken` already match `token`. |
| `SSHPASS=pw` | not redacted (`sshpass -e`) | add `sshpass` to `SECRET_WORD` (`:455`) | env/assign rules then handle `SSHPASS=`, `export SSHPASS=`, `.env`. |
| `ldapsearch -w pw` | not redacted | new `redactToolFlag` row (`:1357`), gate `ldap` | `ldapsearch/ldapmodify/ldapadd/ldapdelete/ldapwhoami/ldapcompare/ldappasswd -w pw`; also `-y file` and `-W` (prompt) stay. `ldappasswd -s/-a` optional. Must not touch `grep -w`, `wc -w`, `git diff -w`, `rg -w`. |
| `htpasswd -b file user pw` | not redacted (also `-bc`) | new rule, gate `htpasswd` | positional: 3rd operand after flags containing `b` (`-b`, `-bc`, `-nb`, `-nbB`); with `-n` there is no file (`-nb user pw`: 2nd operand). `-i` reads stdin: leave. |
| `dckr_pat_...` | `export X=dckr_pat_...` NOT redacted; in prose after "token" redacted only by entropy context | `TOKEN_PATTERNS` (`:128` area): `{NB}dckr_pat_[A-Za-z0-9_-]{20,}`, gate `dckr_pat_`, kind `docker-token` | `TOKEN_PREFIXES` is derived from gates, so `trimPartialSecret` learns it for free. |
| pretty `"password":\n "..."` | `redact()` raw: NOT redacted; `redactKeepBreaks` and `redactThenFlat`: redacted | S-46 closed it for output layers. Tests: `redact.test.ts:1618`, `redact-multiline-corpus.test.ts:69,245` | Open point: bare `redact()` still leaks it (quoted next line is skipped on purpose, `:1130` `/^[=:{}\[...]/`). Only add a corpus row asserting the current layers; do not change `redactNextLine` for quotes (fail-open-neutral, large blast radius). |
| URL `?key=` / `&key=` | `?apikey=`, `?api_key=`, `?access_token=` redacted; `?key=V`, `&key=V`, `?sig=V` NOT (google `AIza` shape is caught by the token rule: `redact.test.ts:65`) | new rule after `TOKEN_PATTERNS` so `[redacted:google-key]` stays | `(?<=[?&])key=([A-Za-z0-9_%.~+/-]{8,})`; skip placeholders/references. Keep `sig`/`code`/`signature` out (open question Q4). |

Tests/goldens at risk: no `-w`, `htpasswd`, `pgpass`, `dckr_`, `SSHPASS`, `auth` expectation exists in `redact*.test.ts`; no fixture jsonl or `__golden__` file contains these shapes (grep clean). Only `redact.test.ts:65` constrains `?key=` (stays satisfied if the new rule runs after the token pass and skips `[redacted`). Add rows to `redact-corpus.test.ts` (SHAPES x CONTEXTS) and the cli corpora; new secrets assembled from fragments (fixture secret scan, AGENTS.md privacy).

Benign over-redaction risks: pgpass shape matches `host:port:a:b:c`-style 5-field colon lines (e.g. `a:80:b:c:d` in logs, rare; IPv6 has no `*`/digit field 2 in that position with 5 fields only after address). `?key=` hits React/`key=` query strings with real ids (fail-closed, accepted). `sshpass` as a key name in prose `sshpass=1` (len < 3 stays). ldap `-w` after a gate word only.

## 2. `isEnvFilePath` (L7)

`redact.ts:32-35`: today true for `.env`, `.env.*`, `*.env`; false for `.envrc`, `.env-local`, `.env_prod` (measured). Only consumer: `export-html.ts:195` (diff path -> `envFile`). Change: add `base === ".envrc" || base.startsWith(".env-") || base.startsWith(".env_")`. Keep the `.example/.sample/.template/.dist` question out: README claims sensitive-path excludes them (`README.md:138`) but redaction is fail-closed, so redact them too (current `.env.example` already true).

CONFLICT: `redact.test.ts:215` asserts `isEnvFilePath("a/.envrc") === false`. Expectations must not be edited (AGENTS.md). Stop and report to owner with evidence (`.envrc` is `export KEY=value`, direnv loads secrets). Default: owner approves changing that single expectation; otherwise `.envrc` is dropped from S-47 and only `.env-*`/`.env_*` ship.

Risk: `.envrc` often has non-secret `export PATH=...`; `envFile` redacts every value (`redactEnvLines` `:1506`) - accepted, same as `.env.example` now.

## 3. realpath and logical `--dir` (L2)

Today: `cli.ts:413` `dir = resolve(values.dir ?? cwd)` is logical, never realpath'd. Sessions record the physical cwd, so a symlinked `--dir` leaves the physical path in prompts/commands: probe `redact("/real/phys/proj/src/a.ts", {repoDir:"/link/proj"})` returns the physical path unchanged. Core replaces one dir only (`RedactOptions.repoDir` `:19`, `replaceRepoDir` `:1554`, call `:1914`).
Call sites passing the dir: `cli.ts:399` (`--json`), `cli.ts:403` -> `format.ts:122-127` (`repoDir ?? opts.dir`), `cli.ts:157` -> `summary.ts:141-153` (`opts.root` = `rootOf` = `f.root ?? dir`), `export.ts:249` (`file.root ?? cmd.dir`). `cli.ts:469` prints `dir` when `--raw` only. `api.ts:438,521` already use `realpathSync` for the server.
Minimal change: `RedactOptions.repoDirs?: readonly string[]` (or `repoDirAlias`), core loops `replaceRepoDir` longest first (core stays Node-free, AGENTS.md Contracts). The cli computes `[dir, realResolve(dir)]` once (`paths.ts:5` `realResolve` exists) per root; same for worktree roots (`discover.ts:194`). Test: tmpdir symlink (pattern in `archive.test.ts:2`, `api.map.test.ts:3`), assert neither path appears in `--list`, `--json`, `--summary`, `--export`. No golden uses a symlink.
Risk: realpath can equal HOME-based path; then `<repo>` wins before `~` (order `:1914` before `:1915`), as today.

## 4. Control characters in `formatText` (L1)

`format.ts:121-` prints `redFlat(p.text)`, `redFlat(s.title)`, `red(s.branch)`, `red(p.reason)`, file paths, warnings. Probe: ESC `]0;..` BEL, `ESC[2J`, C1 `\u009b`, bidi `\u202e` all survive `redactThenFlat`, `redactKeepBreaks` and `cutForDisplay` unchanged. `oneLine` (`format.ts:21`) only collapses whitespace. The same stripping already exists as `stripDroppedControls` (`export-html.ts:46-50`: C0 except `\t\n`, DEL, C1, bidi overrides) and is applied before redaction in `summary.ts:20,26,50`; format.ts has none.
Change: in `formatText` wrap `red`/`redFlat` (`format.ts:127-128`) with `stripDroppedControls` BEFORE redaction (split tokens must not bypass redaction, per the comment at `export-html.ts:44`); do not strip the deliberate `paint` ESC (`format.ts:17`). Tests at risk: `format.test.ts:41,45` (color on/off; unaffected as paint is added after). Check `raw` mode: `--raw` returns text unredacted by design; stripping still applies? Q5.
Risk: legit tabs/newlines kept; `\r` in Windows output is dropped (fine for one-line cells).

## 5. `@` and `#` in `--summary` (L3)

`summary.ts:54-57` `mdText` escapes only `\ | \` * _ [ ] < > ~`, after `flat()` (newlines gone, so no line-start heading can form). So `@octocat`, `@org/team` (pings) and `#123` (links an issue/PR) are live in the heading (`:154`), table prompt cell (`:77`), reason (`:184`), inherited ids. Neutralising here = backslash-escape (`\@`, `\#`) in `mdText` only; `mdCode` content is a code span and is already inert. Not `#` at line start (no multi-line text reaches `mdText`).
Golden conflict: `packages/core/fixtures/sessions/__golden__/scoped-checks.summary.md:40` holds `pnpm --filter @acme/web test` inside `mdText(summaryReason)`; escaping `@` changes it to `\@acme/web`. Goldens change only when the plan's gate block lists them (AGENTS.md): list `scoped-checks.summary.md` in the plan, or narrow the rule (Q3). Other summary goldens have `#` only in headings (verified by grep). `summary.test.ts:262` (`mdText("a\r\nb c")`) unaffected.
Alternative: zero-width space after `@`/`#`; rejected (invisible, copy-paste hostile, diff noise).

## 6. README "Known gaps" vs code (L8, N3)

`packages/cli/README.md:244-250` list vs measured:
- "secret shorter than 6 chars without quotes": stale; `password=abcd` (4) and `password: abcde` are redacted (`redactAssign` minLen 3/4, `:735`). Real floor: 3 chars (4 for non-pass-like `:`).
- "`${TOKEN:-value}` not redacted": stale/wrong; result is `${TOKEN:[redacted:secret]}` (value hidden, `:-` mangled).
- "Windows paths inside JSON strings (escaped backslashes)": `C:\\Users\\bob\\x` -> `~\\x`, redacted. Stale. But `C:/Users/bob/a` -> `C:~/a` (drive letter left, cosmetic).
- "Capital letters and `_` only": true (`PASSWORD=ABC_DEF_GHI` stays).
- User name case-sensitive: true (`JSMITH` stays with usernames `Jsmith`). `/home/dashboard` -> `~`: true.
- Missing gaps (N3, true today): user names < 3 chars and `root/user/admin/redacted/email/repo` never replaced (`redact.ts:1531,1920`; `owner al wrote` unchanged); homes outside `/home`, `/Users`, `/root` not mapped (`HOME_UNIX` `:1527`): `/export/home/jsmith`, `/usr/home/..` leave the name (only `<user>` word-replace catches it when the name is known), `/mnt/c/Users/bob`, `/Volumes/x/Users/bob`, `/data/home/bob` unchanged; `/home/jsmith2` -> `~` (prefix over-match).
- Missing gaps from this slice if not fixed: pretty-printed value in bare `redact()`, block scalars (if Q6 defers), `sig=`/`code=` query params.
- Over-claim, other slice: "Masked exit codes" (`README.md:159`) is status territory (S-53/S-54, already edited in S-43); this change only checks the redaction sections (`:232-250`), and the "What is redacted" list must gain: pgpass, docker auth, ldap/htpasswd flags, `?key=`, block scalars.
Code change for N3 is out of scope (roadmap says README matches the code); default: document, do not widen HOME rules (they would hit `/home/<x>` false names).

## 7. YAML block scalars (deferred from S-46)

Today: `password: |\n  hunter2xyzabc` and `>`, `|-`, `>-`, `secret_key: >-` leak in plain, keep-breaks and flat (`password: | hunter2xyzabc other: 1`). Cause: `redactNextLine` regex (`:1031`) requires `[:=][ \t]*` immediately before the line end, so the `|`/`>` indicator breaks the match; the same-line rules see `|` as a 1-char value (< 3, `:735`).
Change point: extend that regex with an optional block indicator `(?:[|>][+-]?[1-9]?[+-]?[ \t]*(?:#[^\r\n]*)?)` and add a branch (near the list branch, `:1065-1120`) for secret keys only (`isSec`, not `tokensKey`): redact the content of every following line whose indent (`indentCols` `:1013`) is greater than the key line's indent, until a de-indent; blank lines inside the scalar continue; cap (e.g. 200 lines / 8 KB) then fail closed by redacting to the cap. Keep line indent, replace content with `[redacted:secret]`; no length/mix gate (a 3-char line like `Zq8` leaks nothing useful but fail closed; existing next-line rule needs len >= 8 and digit-or-mixed-case `:1170-1177`, wrong for a block).
Counting: one `st.count++` per redacted line (list branch does the same). Idempotence: a placeholder line is skipped (`isPlaceholder`).
Tests at risk: `redact.test.ts`/`redact-multiline-corpus.test.ts` list rows (`:49-64`) and prose negatives containing `key: |`; none uses a secret key with `|`. Add rows with `keepBreaks: true` and one flat-path row (collapsed `password: | V other: 1` is NOT recoverable after flattening: flat pass only sees `|`, so redaction must happen in the raw pass; guaranteed because S-46 runs pass 1 on raw first).
Over-redaction: `secret_key_file: |` excluded by `NOT_SECRET_SUFFIX`; docs blocks such as `description: |` are not secret keys; a `password: |` that holds a PEM is already redacted earlier by `redactPem` (placeholder lines skipped). K8s `data: ... password: <b64>` is same-line, unchanged.

## 8. Recommended phases (one rule group each; gate before each commit, `schema: no`, `deps: no`)

1. P1 tokens and env: `dckr_pat_` pattern, `SSHPASS` secret word, `.env-*`/`.env_*` (+ `.envrc` pending Q1). Files: `redact.ts`, `redact.test.ts`, `redact-corpus.test.ts`. Goldens: none.
2. P2 command/file shapes: `ldap* -w`, `htpasswd -b`, `.pgpass`, docker `"auth"`, URL `?key=`/`&key=`. Files: `redact.ts` + tests/corpora (core and cli). Goldens: none. Run `redact.perf.test.ts`.
3. P3 block scalars: `redactNextLine` extension + multiline corpus rows. Files: `redact.ts`, `redact-multiline-corpus.test.ts`.
4. P4 paths: `repoDirs` option, cli realpath plumbing at 4 call sites, symlink e2e test. Files: `redact.ts`, `cli.ts`, `export.ts`, `summary.ts`, `format.ts`, tests.
5. P5 display: `formatText` control stripping; `mdText` `@`/`#` escape. Goldens: `scoped-checks.summary.md` (gate block must list it).
6. P6 docs: README `:232-250` rewrite (stale gaps out, N3 gaps in, new shapes in), roadmap note. Low tier.

## Open questions (default: fail closed)

- Q1 `.envrc`: needs editing `redact.test.ts:215` (`a/.envrc` false). Default: stop, ask owner; if no answer, ship `.env-*`/`.env_*` only.
- Q2 `.pgpass`: shape-only rule (default yes) vs only when the text mentions `pgpass` (leaks file content read via tool results, which carry no path). Default: shape-only.
- Q3 `@`/`#`: escape all `@`/`#` in `mdText` (default; changes one golden) vs only `@\w` and `#\d`. Default: `@` before a word char and `#` before a digit; golden still changes.
- Q4 other query params (`sig`, `signature`, `code`, `auth`): Default: only `key` now; list others as a README gap.
- Q5 `--raw` with control chars: default keep raw bytes except never print ESC? Default: raw stays raw (user asked), redacted mode strips.
- Q6 block scalars in this slice: default yes (deferred explicitly to S-47).
- Q7 bare `redact()` pretty-JSON gap: default document in README, no code change.
- Q8 `--dir` realpath: replace both paths (default) vs print a warning when they differ. Default: both, no warning.
