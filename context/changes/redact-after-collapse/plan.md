# redact-after-collapse (S-46) Implementation Plan

## Overview

Roadmap S-46 (v0.6, High), M1 / R12. Multi-line redaction rules must survive one-line display. Research: `context/changes/redact-after-collapse/research.md` (read it first; all file:line from there). Redaction fails closed.

## Current State Analysis

Core stores flattened text (titles and step texts via `steps.ts:71` `oneLine`, slash args `parse.ts:310`, `hintOf` `parse.ts:317`), and renderers redact the flat text (`summary.ts:68,83,88,145` `red(flat())`, `format.ts:127,132`, `export-html.ts:130`). Rules that need the newline (`redactPem`, `redactNextLine`, `redactSecretTableCells`, `redactNetrc`, `ENV_LINE`) miss after flattening; rules that a newline breaks (`password:\nhunter2`, pretty JSON, `--password\nX`) miss before it. Leaks reproduced in `--summary`, `--list` header, `--json` title, export h1 and a Bash step. Only the first YAML list item under a secret key is hidden; `tokens:\n - "X"` is not.

## Desired End State

- One helper `redactThenFlat(x): RedactResult` = `redact(flat(redact(x)))` with the counts of both passes summed (pass 2 must find nothing new on an already-redacted placeholder: test `count: 0`). Pass 1 runs only when the input has a line break (`/[\r\n\u2028\u2029]/`); single-line input does one `redact(flat(x))` (perf budgets unchanged). `flatRedacted` (the variant where the caller cuts afterwards) uses the same two passes, so every cut happens after both passes in `packages/core/src/redact.ts`, used wherever core flattens text for storage or display, and by the renderers that flatten (`summary.ts`, `format.ts`, `export-html.ts`). Cuts happen after it (S-45/S-55 cut rules unchanged).
- `meta.title` / `opts.title` (`analyze.ts:1167`) go through it too.
- Every list item under a secret key is redacted, with termination rules: consecutive items at the same or deeper indent; stop at a blank line, a de-indent or a non-list line. `tokens:` counts only when the item values look like secrets (token shape or high entropy), and a list preceded by prose (`Reset password:\n- click save`) is not redacted. Before phase 4 lands, re-run the fixture scan against the new rule: zero golden diffs, else STOP.
- A synthetic multi-line corpus runs through `--summary`, `--list`, `--json`, HTML export and the LLM input with no leak.
- No golden, label or existing expectation changes (`parse.test.ts:319` unchanged).

## What We're NOT Doing (orchestrator decisions 2026-12-02; owner may override)

- Q1: redact in core before flattening; `--raw` shows a placeholder for a multi-line secret in a title or reason (fail closed). No raw newlines stored.
- Q4: play captions and the local API stay unredacted (local UI by design).
- No schema change, no new dependency.

Plan review by agy Neon (2026-12-02): APPROVE WITH CHANGES; all 5 findings folded in (`reviews/plan-review-agy.md`).

## Phase 1: core helper and core call sites

**Files**: `packages/core/src/redact.ts` (`redactThenFlat`, `flatRedacted`), `packages/core/src/steps.ts` (`oneLine` ~71), `packages/core/src/parse.ts` (~310, ~317), `packages/core/src/analyze.ts` (title ~1167), `packages/core/src/index.ts` (export), tests in `redact.test.ts`, `steps.test.ts`, `parse.test.ts`.
**Tests**: both-order rows (`password:\nhunter2`, pretty JSON `"password":\n"V"`, `--password\nV`, a secret table, a YAML list, PEM) through `redactThenFlat`; idempotence with pass-2 `count: 0`; `oneLine` with a multi-line secret and with a flat-first shape cut mid-secret; slash args and hint with a secret; `opts.title`/`meta.title` with a multi-line secret; a >200-char PEM in `PromptAnalysis.text`.

## Phase 2: renderers

**Files**: `packages/cli/src/summary.ts` (4 sites), `packages/cli/src/format.ts` (~127, ~132), `packages/cli/src/export-html.ts` (~130; its `(N redactions)` count must not double-count), `packages/core/src/llm-input.ts` only if its normalisation collapses newlines before redaction (verify first and report), `failureExcerpt` consumers (`steps.ts:118`) traced, their tests.
**Tests**: a multi-line secret in the first prompt does not leak in `formatSummary` (titles on/off), `formatText`, `--json`, `renderExport`.

**Deviation (phase 3, orchestrator 2026-12-02):** `redactAnalysis` (`--json`) keeps line breaks: use `redact(x)`; only when `redactThenFlat(x)` finds more secrets than `redact(x)` (higher count) use the flattened two-pass result (fail closed). A heredoc command in `--json` keeps its newlines; pretty JSON `"password":\n"V"` in a `--json` field is still redacted. Helper: `redactKeepBreaks` in `redact.ts`, also used by HTML export `t()` and `condenseForTitle` so flatten-first shapes do not leak there.

## Phase 3: multi-line corpus

**Files**: new `packages/cli/src/redact-multiline-corpus.test.ts` (research §5: shapes × contexts × outputs, `leaks()` with MIN_LEAK 8, positive control, idempotence, `condenseForTitle` for the LLM input).

## Phase 4: list items under a secret key

**Files**: `packages/core/src/redact.ts` (`redactNextLine` list items per the termination rules above), tests in `redact.test.ts` (2- and 3-item lists, nested, quoted; benign: prose-preceded bullets, `tokens:` of lexer/CSS words, a blank-line break) and corpus rows.

## Success Criteria (each phase)

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

```gate
allow: ^packages/core/src/(redact|steps|parse|analyze|index|llm-input)(\.test)?\.ts$
allow: ^packages/core/src/redact\.perf\.test\.ts$
allow: ^packages/cli/src/(summary|format|export-html)(\.test)?\.ts$
allow: ^packages/cli/src/redact-multiline-corpus\.test\.ts$
allow: ^context/(changes|archive)/redact-after-collapse/
deps: no
schema: no
```

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: core helper and core call sites

#### Automated

- [x] 1.1 New tests fail on the old code and pass
- [x] 1.2 pnpm check and gate

### Phase 2: renderers

#### Automated

- [x] 2.1 New tests fail on the old code and pass
- [x] 2.2 pnpm check and gate

### Phase 3: multi-line corpus

#### Automated

- [x] 3.1 New tests fail on the old code and pass
- [x] 3.2 pnpm check and gate

### Phase 4: list items under a secret key

#### Automated

- [ ] 4.1 New tests fail on the old code and pass
- [ ] 4.2 pnpm check and gate
