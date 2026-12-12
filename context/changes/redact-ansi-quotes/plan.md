# redact-ansi-quotes (S-56) Implementation Plan

## Overview

Roadmap S-56 (v0.7, High), R8, R9. Redaction must work through ANSI colour codes and on quoted secret values that contain `(` or `[`. Research: `context/changes/redact-ansi-quotes/research.md` (read it first; all file:line from there). Redaction fails closed.

## Current State Analysis

- R8: `stripDroppedControls` (`export-html.ts:48`) deletes ESC but leaves `[31m` / `]8;;url` residue, which breaks the redaction lookbehind (`redact.ts:112`): export, summary and `--list` leak tokens split or wrapped by CSI/OSC. `--json` (`format.ts:64`) and LLM input (`llm-input.ts:117`) do no stripping. `ANSI_RE`/`stripAnsi` live in `play.ts:35`.
- R9: `isNonLiteral` (`redact.ts` ~693-695) treats any value containing `( [ {` as code, even when quoted under a secret key: `password: "abc(def"`, `PASSWORD='p[ss]w0rd'` leak.

## Desired End State

- `stripAnsi` (complete CSI and OSC sequences, OSC ended by BEL or ST) moves to core and runs first: at the `redact()` entry and in `stripDroppedControls`, `redactAnalysis`, `pushField` (LLM input). Order everywhere: strip ANSI → strip controls → redact. `--raw` keeps raw text. Bare C1 `\u009b` is not treated as CSI (`format.test.ts:311` unchanged). Play keeps its own display stripping (unredacted by design).
- A quoted value under a secret key is redacted even when it contains `(`, `[` or `{`, unless the whole value is a placeholder, a `<…>` placeholder, `${VAR}` or a single `{{ }}` template with a brace-free body (flag from `redactAssign`'s quoted branches only; other `isNonLiteral` callers unchanged).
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

## Plan review (agy Neon, 2026-12-02): APPROVE WITH CHANGES, all findings accepted (`reviews/plan-review-agy.md`). These override the text above.

1. `stripAnsi` and the dropped-control strip (`DROPPED_CONTROL_CHARS_RE` / `stripDroppedControls`) both move into `packages/core/src/redact.ts`, exported from `index.ts`; `export-html.ts` imports them; `llm-input.ts` edits and tests belong to P1.
2. `stripAnsi` also removes charset designations (`ESC [()*+] [0-9A-Za-z]`, e.g. `tput sgr0` = `ESC ( B`) and ST-terminated DCS/SOS/PM/APC strings (`ESC [PX^_] … ESC \`); OSC ends at BEL or ST. A bare ESC + letter stays (`format.test.ts:311`). 8-bit `\u009b` CSI is a README gap.
3. The owner approved the conservative R9 rule after implementation review. For a closed quoted value containing an opening bracket, preserve a complete redaction marker, a whole `<…>` placeholder, a whole `${VAR}` reference, or one template matching `^\{\{[^{}]*\}\}$`. Redact nested or adjacent templates, shell command substitutions and named percent-format values. The existing dotted-reference rule continues to preserve `process.env.DB_PASSWORD`. This decision supersedes the two S-56 corpus rows that previously preserved command substitutions and adjacent templates.
4. `stripAnsi` fast path: return the input when it has no ESC. Read `e2e.test.ts:49` and `format.test.ts:45-49` before touching that path; if they expect ANSI in redacted output, STOP and report.
5. Tests also: OSC ended by ST, a secret inside an OSC 8 URL, `buildLlmInput` with ANSI + controls, idempotence `redact(redact(x)) === redact(x)`, a long unterminated CSI/OSC input (no leak, linear time in `redact.perf.test.ts`).

## December acceptance follow-up (2026-12-10)

### Phase 4: verify the same synthetic corpus at all five output boundaries

The December roadmap adds common-corpus evidence to the implemented phases. Extend `packages/cli/src/redact-outputs.test.ts` with short, individually identifiable prompts for CSI colour, a CSI inside a token, OSC metadata, a quoted bracket password, and a quoted value crossing a newline. Send one synthetic session through the built CLI for list, JSON, summary and HTML and capture the actual chat request bodies with a loopback model stub. Require the public prompt labels in each output, reject each private marker fragment, and verify the raw list and JSON expose the synthetic input as documented. Verify the existing ANSI and multiline perf budgets with the full check. Retain the existing gate block and existing expectations. Record the results in the implementation review.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: core stripAnsi

#### Automated

- [x] 1.1 New tests fail on the old code and pass
- [x] 1.2 pnpm check and gate

### Phase 2: cli paths

#### Automated

- [x] 2.1 New tests fail on the old code and pass
- [x] 2.2 pnpm check and gate

### Phase 3: quoted values with brackets

#### Automated

- [x] 3.1 New tests fail on the old code and pass
- [x] 3.2 pnpm check and gate

### Phase 4: five-output acceptance

#### Automated

- [x] 4.1 Synthetic corpus reaches five outputs and raw controls
- [x] 4.2 Full check including perf and phase gate
