# status-chain-2 (S-53) Implementation Plan

## Overview

Roadmap S-53 (v0.7, High + real-log audit), review rows R2, R3, R4, R5, R17 and L6 of `docs/review-2026-12-01.md`. FR-002/FR-004: a check is `checked` only when it actually ran and its exit was observed. Research: `context/changes/status-chain-2/research.md` (file:line for every form; read it first).

## Current State Analysis

See research §0. Two existing mechanisms hide a check result: (A) `unobserved` (`resultUnobserved`, exit 0 with no failure line → hidden, `analyze.ts:846-850`), and (B) `filtered` (non-zero exit not owned by the check → hidden unless `findMaskedFailure` finds a line, `analyze.ts:815-819`). Nothing looks at operators before a check; `!` is stripped as a prefix (`check-patterns-classify.ts:129`); `exitMasked` looks only at the check's own operator; `isCountOnly` knows only `wc` and counting greps; `isFilteredCheck` applies to any check segment; `flake8 --exit-zero` with a diagnostic stays `checked`.

## Desired End State

- `true || T` (any `A || T`) with exit 0 and no failure text: no result (hidden); with a non-zero exit it stays `failing` (A failed, so T ran). `false && T`, `exit N && T`, `return N && T`: neither exit counts.
- `! T` (also `time ! T`, `! FOO=1 T`, and `! a | T`: `!` negates the whole pipeline): neither exit direction counts; only a failure line in the output makes it `failing`.
- `T >/dev/null 2>&1 && echo ok || true` and `... ; true`: hidden (output discarded, exit masked by a later operator).
- `T | head ...`, `T | true`, `T | :` without `pipefail`: hidden unless the output shows a failure.
- `go vet && go test | grep FAIL`: a non-zero exit is owned by `go vet`, so it stays `failing`; `cd x && pnpm test | grep FAIL` keeps its S-42 behaviour.
- `flake8 --exit-zero` whose output has a flake8 diagnostic line (`path:line:col: F401 ...`) is `failing`; a clean run stays `checked` with the note.
- Every existing test expectation and every `*.labels.json` unchanged. Real-log PRE/POST audit recorded as aggregates.

## What We're NOT Doing (owner decisions taken by the orchestrator, 2026-12-02; owner may override)

- **`T && x &` (R4 first half) is deferred.** Moving the `&` walk would change `analyze.test.ts:1903`, an existing expectation that S-42 round 1 set deliberately (roadmap "S-42 behaviour to re-read" lists `pnpm test && echo ok &` as unreliable). AGENTS.md forbids editing it; queued for the owner in `context/ORCHESTRATION.md`.
- **`tail` stays observed** (R17 partial). `masked-exit.labels.json` prompts 3 and 7 and ~12 expectations pin `T | tail` as `checked` with the note; labels are ground truth.
- `A && T` with an arbitrary failing `A` (`cd x && pnpm test`) is not touched; only literal `false` (and `exit`/`return` builtins) before `&&` count as "T may not have run".
- An `unreliable` exit-0 check with clean output stays `checked (exit code not verified)` (S-42 rule).
- No `truth.py` change; no golden changes; no schema change; no new dependencies.

## Implementation Approach

One rule per phase, failing test first, smallest first. A new `CheckRec` flag `exitNotOwned` (both exit directions: exit 0 → hidden unless failure text; non-zero → ignored+hidden unless failure text) carries `!` and `false`/`exit`/`return` `&&` forms. `A || T` uses only the exit-0 path (`unobservedSegments`). `filtered` stays a separate, non-zero-only flag. `analyze.ts:840` must call `findMaskedFailure` when `unreliable || exitNotOwned || unobserved`, so an exit-0 run with `2 failed` is `failing`, not hidden. Command-level flags aggregate with `.every` over check segments (as `resultUnobserved`), never `.some`.

Plan review by agy Neon (2026-12-02): APPROVE WITH CHANGES; all 5 findings folded in (`reviews/plan-review-agy.md`). README `packages/cli/README.md` "Masked exit codes" gets one sentence per phase.

## Critical Implementation Details

- And-or lists are left-associative: `segs[i-1].op === "||"` means "may not have run" (exit-0 path only). `&&` directly after a literal `false`/`exit`/`return` segment means "did not run" (both paths), but only when that segment is not itself preceded by `||` in the same list (`true || false && T` runs T). Do not generalise to arbitrary failing commands.
- Pipelines bind tighter than and-or: `T >/dev/null 2>&1 && a | b` cannot mask T. `!` applies to a whole pipeline: walk back across `|` to the pipeline head and test `isNegated` there.
- `isNegated` must reuse the `PREFIXES` walk of `stripPrefixes` and report whether a `!` was consumed, so `time ! T` and `! time T` both count.
- Any rule change that would alter an existing expectation or label is a STOP: report, do not edit.

## Phase 1: flake8 diagnostic signal (L6)

### Changes Required:

**File**: `packages/core/src/check-patterns.ts` (`FAILURE_SIGNALS`), tests in `packages/core/src/check-patterns.test.ts` and `packages/core/src/analyze.test.ts`.

**Intent**: One signal for a flake8/pycodestyle/pyflakes diagnostic line, built like the other signals with `LINE_START` (ANSI/indent tolerant): `${LINE_START}\S+\.pyi?:\d+:\d+: [EFWC]\d{3} `. Tests: `flake8 --exit-zero` + `src/a.py:1:1: F401 'os' imported but unused` → `failing`; the same line with ANSI colour → `failing`; `2026-12-01T12:34:56: E200 ok` → no match; clean `--exit-zero` output → `checked` with the note (`analyze.test.ts:1878` unchanged). Check that no other runner's output in existing tests and fixtures matches the new signal (grep; report).

### Success Criteria:

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

---

## Phase 2: `exitMasked` sees a later operator (R4 second half)

**File**: `packages/core/src/check-patterns-evidence.ts` `exitMasked`.

**Intent**: Masked when the check's own op is `|`, or a later segment (not the last) has op `||`, `;` or `\n` (a later `|` binds tighter and cannot mask the check). Tests: `pnpm test >/dev/null 2>&1 && echo ok || true`, `... && echo ok; true` and `... && echo ok` + newline + `true` → hidden (no checks ran); `pnpm test >/dev/null 2>&1 && echo ok | cat` and `pnpm test >/dev/null 2>&1 && echo ok` unchanged (`check-patterns.test.ts:975-1001` table unchanged).

### Success Criteria:

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

---

## Phase 3: a check that may not have run (R2) and `isFilteredCheck` (R5)

**Files**: `packages/core/src/check-patterns-evidence.ts` (or `-classify.ts`), `packages/core/src/analyze.ts`, `packages/core/src/check-patterns-classify.ts` `isFilteredCheck`.

**Intent**: Helpers per Critical Implementation Details: `A || T` → `unobservedSegments` (exit-0 path); `false`/`exit`/`return` `&&` T → new `CheckRec.exitNotOwned`, wired into the exit-0 branch (`analyze.ts:846-850`: hidden unless failure line) and the non-zero branch (`analyze.ts:815-819`: ignored+hidden unless failure line); `analyze.ts:840` scans for a failure line for these too. `isFilteredCheck` additionally requires no earlier check segment. Tests: `true || pnpm test` exit 0 → no checks ran; exit 0 with `2 failed` → failing; `foo || pnpm test` exit 1 → failing; `pnpm test || pnpm lint` exit 0 and exit 1 (unchanged vs today, report the result); `npm ci || npm install && npm test` unchanged; `false && pnpm test` exit 1 → not failing; `exit 0 && pnpm test`, `exit 1 && pnpm test`, `return 0 && pnpm test` → not failing; `true || false && pnpm test` exit 1 → failing; `go vet && go test | grep FAIL` exit 1, empty output → failing; `cd x && pnpm test | grep FAIL` unchanged.

### Success Criteria:

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

---

## Phase 4: negation (R3)

**Files**: `packages/core/src/check-patterns-classify.ts` (`isNegated` next to `stripPrefixes`), `packages/core/src/analyze.ts` (sets `exitNotOwned`).

**Intent**: A negated check (the head of its pipeline carries `!`) owns neither exit direction. Tests: `! pnpm test` exit 0 clean → no checks ran; exit 1 clean → not failing; exit 0 with `2 failed` → failing; `time ! pnpm test`, `! time pnpm test`, `! FOO=1 pnpm test`, `! echo x | pnpm test` same as `! pnpm test`; `! (( x > 1 ))` edit tests in `shell-edits.test.ts` unchanged.

### Success Criteria:

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

---

## Phase 5: pipe sinks `head`, `true`, `:` (R17 partial) + README + audit

**Files**: `packages/core/src/check-patterns-evidence.ts` `isCountOnly` (keep the name or rename to `hidesExit`), `packages/cli/README.md`, `context/changes/status-chain-2/reviews/audit.md`.

**Intent**: `T | head -n 20`, `T | true`, `T | :` without `pipefail` → hidden unless failure text (`T | head -n 20` with `2 failed` in the output → failing); with `set -o pipefail` unchanged; `T | tail -5` unchanged. README "Masked exit codes": one sentence per rule of phases 1-5 and the two deferred items under known gaps. Real-log audit: build the CLI at `main` and at the branch head, run `node scripts/audit/compare.mjs` for both, record only aggregates (projects, rows, status counts per category, every delta with count and category). No prompt text.

### Success Criteria:

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

#### Manual Verification:

- Orchestrator reads the audit aggregates: every status change is attributed to one of the forms above.

---

## Testing Strategy

Inline-event unit tests next to the research's cited tables (`check-patterns.test.ts`, `analyze.test.ts`). No new fixture files unless a phase cannot be tested inline; new `*.labels.json` files only, never edits.

## References

- Research: `context/changes/status-chain-2/research.md`
- S-42: `context/changes/status-exit-owner/` (plan and findings)
- Review: `docs/review-2026-12-01.md` R2-R5, R17, L6

```gate
allow: ^packages/core/src/(check-patterns|check-patterns-evidence|check-patterns-classify|analyze)(\.test)?\.ts$
allow: ^packages/cli/README\.md$
allow: ^context/(changes|archive)/status-chain-2/
deps: no
schema: no
```

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: flake8 diagnostic signal (L6)

#### Automated

- [x] 1.1 New tests fail on the old code and pass
- [x] 1.2 pnpm check and gate

### Phase 2: exitMasked sees a later operator (R4 second half)

#### Automated

- [x] 2.1 New tests fail on the old code and pass
- [x] 2.2 pnpm check and gate

### Phase 3: a check that may not have run (R2) and isFilteredCheck (R5)

#### Automated

- [ ] 3.1 New tests fail on the old code and pass
- [ ] 3.2 pnpm check and gate

### Phase 4: negation (R3)

#### Automated

- [ ] 4.1 New tests fail on the old code and pass
- [ ] 4.2 pnpm check and gate

### Phase 5: pipe sinks head, true, : (R17 partial) + README + audit

#### Automated

- [ ] 5.1 New tests fail on the old code and pass
- [ ] 5.2 pnpm check and gate

#### Manual

- [ ] 5.3 Orchestrator reads the audit aggregates
