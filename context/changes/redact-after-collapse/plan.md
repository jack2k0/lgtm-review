# redact-after-collapse (S-46) Implementation Plan

## Overview

Roadmap S-46 (v0.6, High), M1 / R12. Multi-line redaction rules must survive one-line display. Research: `context/changes/redact-after-collapse/research.md` (read it first; all file:line from there). Redaction fails closed.

## Current State Analysis

Core stores flattened text (titles and step texts via `steps.ts:71` `oneLine`, slash args `parse.ts:310`, `hintOf` `parse.ts:317`), and renderers redact the flat text (`summary.ts:68,83,88,145` `red(flat())`, `format.ts:127,132`, `export-html.ts:130`). Rules that need the newline (`redactPem`, `redactNextLine`, `redactSecretTableCells`, `redactNetrc`, `ENV_LINE`) miss after flattening; rules that a newline breaks (`password:\nhunter2`, pretty JSON, `--password\nX`) miss before it. Leaks reproduced in `--summary`, `--list` header, `--json` title, export h1 and a Bash step. Only the first YAML list item under a secret key is hidden; `tokens:\n - "X"` is not.

## Desired End State

- One helper `redactThenFlat(x)` = `redact(flat(redact(x)))` (plus a `flatRedacted` variant where the caller cuts) in `packages/core/src/redact.ts`, used wherever core flattens text for storage or display, and by the renderers that flatten (`summary.ts`, `format.ts`, `export-html.ts`). Cuts happen after it (S-45/S-55 cut rules unchanged).
- `meta.title` / `opts.title` (`analyze.ts:1167`) go through it too.
- Every list item under a secret key (and `tokens:\n - "X"`) is redacted.
- A synthetic multi-line corpus runs through `--summary`, `--list`, `--json`, HTML export and the LLM input with no leak.
- No golden, label or existing expectation changes (`parse.test.ts:319` unchanged).

## What We're NOT Doing (orchestrator decisions 2026-12-02; owner may override)

- Q1: redact in core before flattening; `--raw` shows a placeholder for a multi-line secret in a title or reason (fail closed). No raw newlines stored.
- Q4: play captions and the local API stay unredacted (local UI by design).
- No schema change, no new dependency.

## Phase 1: core helper and core call sites

**Files**: `packages/core/src/redact.ts` (`redactThenFlat`, `flatRedacted`), `packages/core/src/steps.ts` (`oneLine` ~71), `packages/core/src/parse.ts` (~310, ~317), `packages/core/src/analyze.ts` (title ~1167), `packages/core/src/index.ts` (export), tests in `redact.test.ts`, `steps.test.ts`, `parse.test.ts`.
**Tests**: both-order rows (`password:\nhunter2`, pretty JSON `"password":\n"V"`, `--password\nV`, a secret table, a YAML list, PEM) through `redactThenFlat`; `oneLine` with a multi-line secret; slash args and hint with a secret.

## Phase 2: renderers

**Files**: `packages/cli/src/summary.ts` (4 sites), `packages/cli/src/format.ts` (~127, ~132), `packages/cli/src/export-html.ts` (~130), their tests.
**Tests**: a multi-line secret in the first prompt does not leak in `formatSummary` (titles on/off), `formatText`, `--json`, `renderExport`.

## Phase 3: multi-line corpus

**Files**: new `packages/cli/src/redact-multiline-corpus.test.ts` (research §5: shapes × contexts × outputs, `leaks()` with MIN_LEAK 8, positive control, idempotence, `condenseForTitle` for the LLM input).

## Phase 4: list items under a secret key

**Files**: `packages/core/src/redact.ts` (`redactNextLine` consumes every consecutive list item; `tokens:\n - "X"`), tests in `redact.test.ts` and corpus rows.

## Success Criteria (each phase)

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

```gate
allow: ^packages/core/src/(redact|steps|parse|analyze|index)(\.test)?\.ts$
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

- [ ] 1.1 New tests fail on the old code and pass
- [ ] 1.2 pnpm check and gate

### Phase 2: renderers

#### Automated

- [ ] 2.1 New tests fail on the old code and pass
- [ ] 2.2 pnpm check and gate

### Phase 3: multi-line corpus

#### Automated

- [ ] 3.1 New tests fail on the old code and pass
- [ ] 3.2 pnpm check and gate

### Phase 4: list items under a secret key

#### Automated

- [ ] 4.1 New tests fail on the old code and pass
- [ ] 4.2 pnpm check and gate
