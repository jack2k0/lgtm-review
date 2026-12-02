# redact-ansi-quotes (S-56) Implementation Plan

## Overview

Roadmap S-56 (v0.7, High), R8, R9. Redaction must work through ANSI colour codes and on quoted secret values that contain `(` or `[`. Research: `context/changes/redact-ansi-quotes/research.md` (read it first; all file:line from there). Redaction fails closed.

## Current State Analysis

- R8: `stripDroppedControls` (`export-html.ts:48`) deletes ESC but leaves `[31m` / `]8;;url` residue, which breaks the redaction lookbehind (`redact.ts:112`): export, summary and `--list` leak tokens split or wrapped by CSI/OSC. `--json` (`format.ts:64`) and LLM input (`llm-input.ts:117`) do no stripping. `ANSI_RE`/`stripAnsi` live in `play.ts:35`.
- R9: `isNonLiteral` (`redact.ts` ~693-695) treats any value containing `( [ {` as code, even when quoted under a secret key: `password: "abc(def"`, `PASSWORD='p[ss]w0rd'` leak.

## Desired End State

- `stripAnsi` (complete CSI and OSC sequences, OSC ended by BEL or ST) moves to core and runs first: at the `redact()` entry and in `stripDroppedControls`, `redactAnalysis`, `pushField` (LLM input). Order everywhere: strip ANSI → strip controls → redact. `--raw` keeps raw text. Bare C1 `\u009b` is not treated as CSI (`format.test.ts:311` unchanged). Play keeps its own display stripping (unredacted by design).
- A quoted value under a secret key is redacted even when it contains `(`, `[` or `{`, unless the whole value is a placeholder, a `<…>` placeholder, `${VAR}` or a `{{ }}` template (flag from `redactAssign`'s quoted branches only; other `isNonLiteral` callers unchanged).
- Corpus rows (research Q3) in `packages/core/src/redact-corpus.test.ts`, `packages/cli/src/redact-shapes-corpus.test.ts`, `packages/cli/src/redact-outputs.test.ts`; README: ANSI no longer a gap; unquoted `password=abc(def` listed as a gap.
- No existing expectation, label or golden changes.

## What We're NOT Doing (orchestrator decisions 2026-12-02)

- Unquoted values with brackets and the other `isNonLiteral` callers (README gap). Unterminated OSC is left to the control strip. R9 spec = roadmap note wording (the review doc has no separate R9 text).

## Phases (each: tests first, `pnpm check`, gate, commit)

1. P1 core `stripAnsi` + `redact()` entry + core corpus rows; run `redact.perf.test.ts`.
2. P2 cli paths (`stripDroppedControls`, `redactAnalysis`, `pushField`) + cli corpus/output rows + README.
3. P3 R9 quoted values + rows (negatives: `password: "[redacted:secret]"`, `"<your-password>"`, `"${VAR}"`, `"{{ secret }}"`).

#### Automated Verification (each phase):

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

```gate
allow: ^packages/core/src/(redact|play|llm-input|index)(\.test|\.perf\.test)?\.ts$
allow: ^packages/core/src/redact-corpus\.test\.ts$
allow: ^packages/cli/src/(format|export-html|summary)(\.test)?\.ts$
allow: ^packages/cli/src/redact-(shapes-corpus|outputs)\.test\.ts$
allow: ^packages/cli/README\.md$
allow: ^context/(changes|archive)/redact-ansi-quotes/
deps: no
schema: no
```

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: core stripAnsi

#### Automated

- [ ] 1.1 New tests fail on the old code and pass
- [ ] 1.2 pnpm check and gate

### Phase 2: cli paths

#### Automated

- [ ] 2.1 New tests fail on the old code and pass
- [ ] 2.2 pnpm check and gate

### Phase 3: quoted values with brackets

#### Automated

- [ ] 3.1 New tests fail on the old code and pass
- [ ] 3.2 pnpm check and gate
