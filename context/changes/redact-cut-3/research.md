# redact-cut-3 (S-55) research

Read-only. Repro values below were run against `main` (b0050b7) with a throwaway script outside the repo; no real logs read.
Sources: `context/foundation/roadmap.md:455,495,513` (S-45, S-55), S-45 review rows `roadmap.md:476-479`, `docs/review-2026-12-01.md:23` (R7), `:27` (R11); R10 is only in the roadmap note (no row in the review doc, grep finds none). S-45 plan: `git show 145a758^2:context/changes/redact-cut-2/plan.md` (`context/changes/redact-cut-2` is not on `main`; archive has only `redact-cut-test`).

## Mechanism (shared)

- `cutForDisplay` `redact.ts:556-578`: slice, optional back-off to whitespace within `wordWindow`, `trimPartialSecret`, then `dropTokenTail` when the cut is mid-token.
- `TOKEN_BODY = /[A-Za-z0-9_+\-/=.~%]/` `redact.ts:580`; `dropTokenTail` `redact.ts:583-590` walks back over TOKEN_BODY, returns `s` if the run is < 8 or has < 4 distinct chars, else `s.slice(0, i)`. A path or `+line` with no whitespace/non-token char is one run, so the result is `""`.
- `cutText` `parse.ts:195` = `cutForDisplay(s, max, "", 0)`.

## 1. R7 (paths, diff lines)

Where cuts happen:
- Stored paths: `parse.ts:309` `filePath = cutText(p, PATH_MAX=1000)` (`PATH_MAX` `parse.ts:17`), `parse.ts:312` SendMessage `to`, `parse.ts:350` Bash-edit `path`. Same helper, same bug.
- Consumers of an empty path: `analyze.ts:198` `editTouch` only checks `=== undefined`, so `""` is a phantom edit; `analyze.ts:911` `classify(filePath ?? "")`; `analyze.ts:792` `target: oneLine(command ?? filePath ?? hint ?? "", 200)` (`??` does not skip `""`); `oneLine` `steps.ts:72-74` = `cutForDisplay(t, 200, "", Infinity)`, so a >200-char whitespace-free path also yields an empty step target (not named in the roadmap, same root cause).
- Diff lines: `diff.ts:61-62` `extractPatch` cuts the whole line incl. marker (`l.length > 2001` -> `cutForDisplay(l, 2001, "")`); the marker is inside the walked run. `diff.ts:93` `createPatch` cuts content before prepending `+` (marker safe, content may become `""`). `diff.ts:140-141` `toHunk` cuts text after the marker (marker safe; text may become `""`). A stored line that lost `+`/`-` reads as context in `toHunk` (`diff.ts:136-141`, else branch), and `countDiffLines` `parse.ts:216-227` counts from the raw array, not the stored one.

Reproductions (current output):
- `cutForDisplay("/" + "src/abcDEF12/".repeat(90), 1000, "", 0)` -> `""` (length 0).
- `cutForDisplay(("/" + "src/abcDEF12/".repeat(90)).slice(0,400), 200, "", Infinity)` -> `""`.
- `cutForDisplay("+" + "Ab1/".repeat(600), 2001, "")` -> `""` (marker lost; line becomes context).
- `cutForDisplay("-x " + "Ab1/".repeat(600), 2001, "")` -> `"-x"` (a space saves the marker; control).
- `cutForDisplay("/Users/me/My Docs/" + "src/abcDEF12/".repeat(90), 1000, "", 0)` -> `"/Users/me/My"` (a path cut at a space; a different path).
- Low-entropy inputs are untouched: `"/a/".repeat(334)` and `"+" + "x".repeat(2100)` return full length. They are not valid repros (distinct < 4).

Minimal change points:
- `redact.ts:583` add a path variant: token walk stops at `/` (keep the slash), e.g. `dropTokenTail(s, body = TOKEN_BODY)` with a path body without `/`, or a small exported `cutPath(s, max)`; callers `parse.ts:309,312,350` and `steps.ts:72` for path targets (`analyze.ts:792`).
- Never `""`: contract in `sanitizeInput` (`parse.ts:309,312`) and `parseBashEdits` (`parse.ts:350`): if the cut is empty, keep the directory prefix up to the last `/`; if none, a fixed sentinel (open question Q-a), never `""`.
- Diff: `diff.ts:61-62` cut `l.slice(1)` and re-prefix `l[0]` (mirror `diff.ts:140`), so the marker is kept even when the text empties. Keep `l.length > DIFF_LINE_CHARS_MAX + 1` check, `cut = true` unchanged. `diff.ts:93` and `:140-141` are already marker-safe.

Tests/goldens that could change:
- `packages/core/fixtures/sessions/__golden__/diffs-mixed.diffs.json` has a 2000-`x` diff line (inputs `diffs-mixed.jsonl` lines 17-18, ~24 KB each). It stays only because of the low-entropy exception (`x` has < 4 distinct). Do not remove that exception in this slice. Other goldens (`*.analysis/steps/diffs.json`, `*.summary.md`, `*.export.html`) have no >200-char token run (grep `[A-Za-z0-9_+/.=~%-]{201,}` hits only `diffs-mixed`).
- Existing tests to keep green: `redact.test.ts:1382-1453` (`cutForDisplay` suite; no path/diff case, so no conflict), `redact-cut.test.ts:73-` (cli), `diff.test.ts:147-175, 197` (`"+" + "w".repeat(1000)` is under the limit), `boundaries.test.ts:102-105`. No existing path expectation found to conflict.

## 2. R10 `trimPartialSecret` (`redact.ts:487-546`)

Current: only the trailing whitespace-free run is examined. `hasTokenPrefix` (`:517`) = run starts with a `TOKEN_PREFIXES` entry (after one leading quote); `isUrlCreds` (`:518`) is anchored `^["']?scheme://user:`; `isAssign` (`isSecretAssignRun` `:472-476`) is anchored `^["']?key(:=|:|=)`, so a quote between key and `:` fails. `isPrevSecret` (`:524-540`) only looks at the previous whitespace word. Delimiters `= : , { [ (` and quotes inside the run are not used to find a second start.

Verified unchanged output (no trim) for `trimPartialSecret("cmd " + X)` with X:
- `url=postgres://u:Hunter2`, `{"db":"postgres://u:Hunter2`, `[postgres://u:Hunter2`, `,postgres://u:Hunter2` (URL creds).
- `x=ghp_abcDEF`, `{"k":"ghp_abcDEF`, `,AKIAIOSFODNN`, `(sk-abc` (token prefixes).
- `{"password":"hunter`, `"token":"abcd`, `a=1,password=hunt`, `pw=abc1` (secret key after quote/comma/brace; the quote before `:` breaks `isSecretAssignRun`).
- `Authorization:Bearer abc` and `x=Bearer` (prev word is `Authorization:Bearer`, not `bearer`).
After `trimPartialSecret` the only remaining guard is `dropTokenTail` (>= 8 token chars, >= 4 distinct), so a 4-7 character password or a repeated-character one survives.

Minimal change: in `trimPartialSecret`, test `hasTokenPrefix`, `isUrlCreds` and `isSecretAssignRun` against every suffix of `run` starting after a delimiter in `[=:,{\[("'\`;|&]` (and let the key regex accept a closing quote before `:`/`=`). On a hit cut at `wsStart` (drops the whole run, as today; fail closed). Linear-time requirement stays (`:480` docs): scan delimiters once.

Tests: `redact.test.ts:537-` `trimPartialSecret` suite (23 calls); every existing "unchanged" case must still pass; new cases = the list above, each `not.toContain` of the value prefix. Risk: over-trim of benign text (`a=1,b=2` stays; `ref=ghp_ok` is a prefix, trimmed by design). `cutCommand` `parse.ts:204-208` re-pads a shorter result to 4000 (S-45 length-padding row), add one test that a trimmed command is still length 4000 with only trailing spaces added.
Goldens: none contain a cut inside such a context (no fixture token run > 200; commands are short).

## 3. R11 4096-char tail (`parse.ts:258-264`, set at `:477-478`)

`blocksTail` returns `slice(len - 4096)`, so the first line may start mid-line without its key (`--password hunter2 ...` cut after `--password `, leaving ` hunter2 failed`). Consumers: `analyze.ts:828` and `:860` pass `ev.tail ?? ev.text` to `findMaskedFailure` (`check-patterns.ts:117-`), which returns one line (shown/exported). `findMaskedFailure` already drops a partial first token when the cut is not at whitespace (`check-patterns.ts:123-130`, S-41); it does not handle a cut at whitespace. `subagents.ts:64` only uses `tail.length`.

Conflicts if the partial first line is dropped entirely:
- `check-patterns.test.ts:519-529`: expects `"2 failed"` from a first line that was partial (`AKIA...EXAMPLE 2 failed` cut at the key), and `/^2 failed/` for a single long line. Dropping the whole first line breaks both; expectations must not be edited -> stop and report if the plan chooses that.
- `parse.test.ts:367-375`: `long.tail` must equal `text.slice(-4096)`, and `:170` `tail` length 4096. So `ev.tail` itself must keep exactly the last 4096 chars.

Recommended default (compatible): keep `tail` as is; add to the tail event a short look-behind `tailLead` (up to 512 chars before the cut, never output) in `parse.ts:477-478`; `findMaskedFailure` (or its caller `analyze.ts:828/860`) redacts `tailLead + firstLine` and keeps only the part inside the tail. Field is internal to events (not Story JSON `schema.ts`, `schema: no`; confirm `ToolResultEvent` is not exported to the schema). Alternative: drop the partial first line only when it holds no failure signal. Decision for owner (Q-b).
Also `check-patterns.ts:75,123` `MASKED_TAIL_MAX` is a second 4096 cut of `ev.text` with the same gap.

## 4. S-45 open rows (`roadmap.md:476-479`)

- Paths: closed by 1 (the row's test: long path with high-entropy segment, no 8-char prefix of it).
- Length padding: stays in `cutCommand` (`parse.ts:204`); phase 2 only needs one test (above). `analyze.test.ts` "a cut command with a revert reverts everything" must stay green.
- Low-entropy exception (`redact.ts:586-589`): out of scope. Removing it changes `diffs-mixed.diffs.json` (golden) and risks padding (`cutCommand` pads with spaces, not a token). Recommend: keep, add one test naming it (the row allows this).
- Wide word window `Infinity`: `steps.ts:73`, `play.ts:43`, `llm-input.ts:221`: not closed by 1-3 (except the path target at `analyze.ts:792`). Out of scope; optional: switch to default window 20 in a later slice (changes step titles, so `*.steps.json` goldens would shift; list them then).

## 5. Corpus/goldens that may shift

- `packages/core/fixtures/sessions/__golden__/*.{analysis,steps,diffs}.json`, `*.summary.md` (via `packages/core/src/golden.test.ts:25-74`, `packages/cli/src/summary.test.ts:52-78`), `*.export.html`, `*.nodiffs.export.html` (`packages/cli/src/export-html.test.ts:27,33`). Expected shift for phases 1-3: none (verified by the 201-char run grep; only `diffs-mixed` hits and is protected by the low-entropy exception).
- Corpus tests: `packages/cli/src/redact-cut.test.ts`, `redact-outputs.test.ts`, `redact-shapes-corpus.test.ts`: run, none uses long paths or tails today.
- `*.labels.json`: untouched by any phase.

## 6. Phases (one rule each, one worktree `../lgtm-review-redact-cut-3`, branch `change/redact-cut-3`)

1. R7: path cut stops at `/`, never `""` (`parse.ts:309,312,350`, `analyze.ts:792` target), diff marker kept at `diff.ts:61-62`. Files: `redact.ts`, `parse.ts`, `diff.ts`, `steps.ts`/`analyze.ts` target, tests. Gate: `schema: no`, `deps: no`, goldens none.
2. R10: `trimPartialSecret` delimiter contexts. Files: `redact.ts`, `redact.test.ts`, one `redact-cut.test.ts` case.
3. R11: tail look-behind. Files: `parse.ts`, `check-patterns.ts`/`analyze.ts`, tests. Run after 1-2 (shares `redact`).
Order 1 -> 2 -> 3; each with `pnpm check` and `node scripts/gate.mjs --base main --plan ...`. Reviewer not Grok if Grok writes.

Open questions (defaults, fail closed):
- Q-a: empty path with no `/` in the cut: sentinel `"<long-path>"` (default) vs keep the head. Default: sentinel; never store `""`.
- Q-b: R11 partial first line: look-behind redaction (default, keeps `check-patterns.test.ts:519-529` and `parse.test.ts:374` green) vs drop the line (breaks those expectations; needs owner decision).
- Q-c: keep low-entropy exception (default yes; named test).
- Q-d: wide word window left for a later slice (default yes).
- Q-e: R10 has no row in `docs/review-2026-12-01.md`; the roadmap note is the only spec (the doc table may use a different number).
