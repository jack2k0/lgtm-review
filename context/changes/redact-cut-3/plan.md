# redact-cut-3 (S-55) Implementation Plan

## Overview

Roadmap S-55 (v0.7, High), review rows R7 (checked), R10, R11 and the open "S-45 paths" row. FR-008 + guardrail "no secrets": display cuts keep long paths and diff markers, never store an empty path, and drop partial URL passwords, token prefixes and secret values wherever they start inside a run. Research: `context/changes/redact-cut-3/research.md` (read it first; all file:line from there).

## Current State Analysis

- R7: `dropTokenTail` (`redact.ts:580-590`) walks `TOKEN_BODY`, which includes `/ . + -`, so a whitespace-free path over the limit (`parse.ts:309,312,350`, `PATH_MAX` 1000; step targets via `oneLine` 200, `analyze.ts:792`, `steps.ts:72-74`) becomes `""`, and a long `+`/`-` diff line loses its marker (`diff.ts:61-62`) and reads as context in `toHunk`. `analyze.ts:198` treats `""` as a real edit.
- R10: `trimPartialSecret` (`redact.ts:487-546`) only checks the start of the trailing run, so `url=postgres://u:Hunter2`, `{"k":"ghp_abc`, `,AKIA…`, `{"password":"hunter` survive a cut.
- R11: the 4096-char tail (`parse.ts:258-264`, `:477-478`) can start right after a secret key (`--password ` cut off), and `findMaskedFailure` returns a line from it without that context.

## Desired End State

- A cut path keeps whole leading path components: on any mid-segment cut it drops back to the last `/` unconditionally (no 8-char / 4-distinct threshold), so no prefix of the cut segment survives. It is never `""` for a non-empty input over the limit; if nothing survives, it is the sentinel `[long-path]` (`cutPath("", max)` returns `""`; inputs under the limit unchanged). Only `filePath` step targets (not `command`/`hint`) use the path cut.
- A cut diff line keeps its marker when it starts with `+`, `-` or a space (mirror `toHunk`, `diff.ts:139-140`); any other line (`\ No newline…`, markerless) is cut whole as today.
- `trimPartialSecret` drops the trailing run when any suffix starting after a delimiter (`= : , { [ ( " ' \` ; | & ? #`) is URL credentials, a token prefix or a secret assignment (key regex accepts a closing quote before `:`/`=`); `isPrevSecret` also tests the previous word's last delimiter-separated segment (`Authorization:Bearer abc`, `x=Bearer abc`). Linear time: sticky (`/y`) regexes or `startsWith(prefix, pos)`, no per-delimiter slicing; a `*.perf.test.ts` case with a delimiter-heavy run.
- The masked-failure line taken from a tail is redacted with look-behind context: `tailLead` = up to 512 chars before the cut, limited to the text after its last `\n`. When `tailLead` does not end in whitespace, the partial first token of the tail is dropped (for `ev.tail` of length exactly 4096 and for the `MASKED_TAIL_MAX` cut of `ev.text`). The redacted lead is removed by matching `redact(lead)` as a prefix of `redact(lead + firstLine)`, not by raw index; if it does not match, the line is dropped (fail closed). `ev.tail` itself stays exactly `slice(-4096)`.
- No golden, label or existing expectation changes; `analyze.test.ts` "a cut command with a revert reverts everything" stays green.

## What We're NOT Doing (orchestrator decisions 2026-12-02; owner may override)

- The low-entropy exception in `dropTokenTail` stays (it protects the `diffs-mixed` golden); Phase 1 adds one test that names it (closes the S-45 row by "it stays").
- The wide word window (`Infinity` in `steps.ts:73`, `play.ts:43`, `llm-input.ts:221`) is not changed, except that path step targets use the path cut.
- R11 does not drop the partial first line (that would break `check-patterns.test.ts:519-529` and `parse.test.ts:367-375`).
- No schema change (`tailLead` is an internal event field; confirm it is not part of `schema.ts`), no new dependency.

Plan review by agy Neon (2026-12-02): APPROVE WITH CHANGES; all 5 findings folded in (`reviews/plan-review-agy.md`).

## Phase 1: paths and diff markers (R7)

**Files**: `packages/core/src/redact.ts` (path variant: exported `cutPath(s, max)` whose tail walk stops at `/`, never returns `""`), `packages/core/src/parse.ts` (`:309`, `:312`, `:350` use it), `packages/core/src/diff.ts` (`:61-62` cut `l.slice(1)` and re-prefix `l[0]`), `packages/core/src/analyze.ts` / `steps.ts` (path target at `:792` uses `cutPath`), tests in `redact.test.ts`, `parse.test.ts`, `diff.test.ts`.

**Tests** (research §1 reproductions): `"/" + "src/abcDEF12/".repeat(90)` cut to 1000 is non-empty, ends at a `/` boundary, keeps no prefix of the cut segment; a cut landing at `…/dir/ghp_ab` keeps no `ghp_`; a path with no `/` → `[long-path]`; `cutPath("", 10)` → `""`; `[long-path]` survives `--summary` Markdown and HTML export; long `" "`-prefixed and markerless diff lines; `"+" + "Ab1/".repeat(600)` keeps `+` and is read as an added line by `toHunk`; a long path step target is non-empty; low-entropy `"+" + "x".repeat(2100)` unchanged (named test of the exception).

## Phase 2: partial secrets after delimiters (R10)

**Files**: `packages/core/src/redact.ts` `trimPartialSecret`, tests in `redact.test.ts` and one case in `packages/cli/src/redact-cut.test.ts`.

**Tests**: every input listed in research §2 is trimmed, plus `https://h/p?token=abcd`, `Authorization:Bearer abc`, `x=Bearer abc`, `{"a":1,"password": "hunter` (`not.toContain` of the value prefix); every existing "unchanged" case in the `trimPartialSecret` suite still passes; `a=1,b=2` unchanged; a trimmed command is still length 4000 with only trailing spaces added (S-45 padding row).

## Phase 3: tail look-behind (R11)

**Files**: `packages/core/src/parse.ts` (`tailLead`, up to 512 chars before the cut, set next to `tail` at `:477-478`), `packages/core/src/check-patterns.ts` and/or `packages/core/src/analyze.ts` (`:828`, `:860`: redact `tailLead + firstLine`, keep only the part inside the tail; same for the `MASKED_TAIL_MAX` cut of `ev.text`), tests.

**Tests**: a tool result whose 4096 tail starts with ` hunter2 2 failed` after `--password ` → the reported masked line has no `hunter2`; a secret inside `tailLead` itself; a tail of length 4096 that starts mid-token (`AKIA…EXAMPLE 2 failed`) → `/^2 failed/`; the `MASKED_TAIL_MAX` cut of `ev.text`; `check-patterns.test.ts:519-529` and `parse.test.ts:367-375` unchanged.

## Success Criteria (each phase)

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

```gate
allow: ^packages/core/src/(redact|parse|diff|analyze|steps|check-patterns)(\.test)?\.ts$
allow: ^packages/cli/src/redact-cut\.test\.ts$
allow: ^packages/core/src/redact\.perf\.test\.ts$
allow: ^context/(changes|archive)/redact-cut-3/
deps: no
schema: no
```

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: paths and diff markers (R7)

#### Automated

- [x] 1.1 New tests fail on the old code and pass
- [x] 1.2 pnpm check and gate

### Phase 2: partial secrets after delimiters (R10)

#### Automated

- [x] 2.1 New tests fail on the old code and pass
- [x] 2.2 pnpm check and gate

### Phase 3: tail look-behind (R11)

#### Automated

- [ ] 3.1 New tests fail on the old code and pass
- [ ] 3.2 pnpm check and gate
