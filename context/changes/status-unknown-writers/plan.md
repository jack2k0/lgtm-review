# status-unknown-writers (S-44) Implementation Plan

## Overview

Roadmap S-44 (v0.6, High + real-log audit), H3. An edit made through a non-built-in tool (MCP or any unknown tool) is an unknown edit: earlier checks no longer cover the prompt. Research: `context/changes/status-unknown-writers/research.md` (read it first; all file:line from there).

## Current State Analysis

Only Edit, MultiEdit, Write and NotebookEdit are edits (`analyze.ts:63, 995`); the parser drops `path`/`content`/`edits` of other tools (`parse.ts:318-346`), so an MCP write after a passing check leaves the prompt `checked`. Real logs: 659 `mcp__*` calls, 0 write-like (so PRE == POST expected).

## Desired End State

- `ToolInput.writeShape?: boolean` (internal, not the Story schema), set in `sanitizeInput` from key names only (no values kept): a path key and a body key per research §2 rule 4.
- `isUnknownWriter(name, input)` per research §2 rules 1-6 (tool part of `mcp__server__tool` only; STRONG words; WEAK words only with a file noun; read-verb veto for the name rule; shape rule always). Remote file tools with a file noun (`create_or_update_file`, `push_files`) count (fail closed); `create_issue`, `create_pull_request`, `add_comment` do not.
- A successful (non-error) unknown write is an `EditRec` with a new `unknown: true` flag: it counts as a code edit with no path, after which earlier checks do not cover the prompt (same launch/result rule as S-54), so the prompt is `unchecked` unless a check runs after it. It is never treated as documentation/scratch (`analyze.ts:1065` must not read it as docs-only). The reason ends with "(mcp edits may be incomplete)"; no file row; `timeSplit` unchanged.
- Subagent threads use the same path.
- No existing expectation, label or golden changes. Real-log audit: transition pairs counted; expected none.

## What We're NOT Doing (orchestrator decisions 2026-12-02; owner may override)

- Research P3 (a missing, too-deep or truncated Agent transcript after the deciding check makes the prompt `unchecked`) conflicts with the `subagent-missing` and `steps-mixed` labels and goldens and `subagents.test.ts:293-296`. Labels are ground truth: P3 goes to the owner queue in `context/ORCHESTRATION.md`.
- Legacy `Task` alias (N4): 0 of 9,755 real calls; only on evidence.
- `partial` does not feed `needsAttention`; no `timeSplit` change; no schema change; no new dependency.

## Phase 1: detection

**Files**: `packages/core/src/parse.ts` (`writeShape`), new helper `isUnknownWriter` (in `analyze.ts` or a new `packages/core/src/unknown-writers.ts`), tests (`parse.test.ts`, a table test for `isUnknownWriter`).
**Tests**: the research §2 examples: edits (`mcp__fs__write_file`, `edit_file`, `create_directory`, `move_file`, `replace_symbol_body`, `apply_patch`, `create_or_update_file`, a tool with `path` + `content`), non-edits (`create_issue`, `create_pull_request`, `add_comment`, `get_file_contents`, `list_files`, a server named `editor` with `list_tabs`, `search` with `path` + `query`); `writeShape` keeps no values.

## Phase 2: judging

**Files**: `packages/core/src/analyze.ts`, tests in `analyze.test.ts`, optionally a new synthetic fixture `packages/core/fixtures/sessions/mcp-edit.jsonl` + `.labels.json` (new files only).
**Tests**: check passes → MCP write → no later check → `unchecked`, reason ends "(mcp edits may be incomplete)"; MCP write → check passes → `checked`; an errored MCP write does nothing; a read-only MCP call does nothing; MCP write in a subagent thread; the prompt with only an MCP write and no check is `unchecked`, not `no-changes`.

## Phase 3: README + audit

**Files**: `packages/cli/README.md` (limits: MCP edits are unknown edits; file list may be incomplete), `context/changes/status-unknown-writers/reviews/audit.md` (orchestrator).

## Success Criteria (each phase)

#### Automated Verification:

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

#### Manual Verification (phase 3):

- Orchestrator records the real-log audit (transition pairs).

```gate
allow: ^packages/core/src/(parse|analyze|unknown-writers|index)(\.test)?\.ts$
allow: ^packages/core/fixtures/sessions/mcp-edit\.(jsonl|labels\.json)$
allow: ^packages/cli/README\.md$
allow: ^packages/web/src/viewmodel(\.test)?\.ts$
allow: ^context/(changes|archive)/status-unknown-writers/
deps: no
schema: no
labels: new-only
```

## Plan review (agy Neon, 2026-12-02): APPROVE WITH CHANGES, all findings accepted (`reviews/plan-review-agy.md`). These override the text above.

1. `push_files`: add `push` to WEAK; the shape rule also looks one level into an array value (`files: [{path, content}]`). Phase 1 tests include `push_files`.
2. An explicit `BUILTIN_TOOLS` skip set (Read, Write, Edit, MultiEdit, NotebookEdit, Bash, Grep, Glob, LS, WebFetch, WebSearch, TodoWrite, Task*, Agent, SendMessage, ExitPlanMode, BashOutput, KillShell, NotebookRead and every tool already handled); `isUnknownWriter` is only consulted outside EDIT_TOOLS/Bash. Negative tests: TodoWrite, Agent, SendMessage, an Edit without `file_path`.
3. `packages/web/src/viewmodel.ts` `incompleteMarkers` (~129-135) learns the "(mcp edits may be incomplete)" suffix; added to the gate.
4. Name rule: a STRONG word counts only with a file noun or with no object noun after it (`write`, `edit_file`, `apply_patch`, `replace_symbol_body`); `edit_issue`, `move_issue`, `append_comment` are not edits. The read veto is overridden only by the shape rule (`get_patch`, `get_edit_history` are not edits). Handle >2 `__` segments (tool part = after the second `__`) and camelCase acronyms (`createJSONFile`).
5. Hook in the non-Bash branch (~1077): `files: []`, `doc: false`, `scratch: false`, `unknown: true`, via `noteEdit`. A `checked` prompt whose MCP write is covered by a later check does not get the suffix; only an uncovered MCP write makes the prompt `unchecked` with the suffix.
6. Tests also: check launched before the MCP write finished → `unchecked` (S-54); docs edit + MCP write → `unchecked`, not docs-only; subagent MCP write before and after a main-thread check (writeShape survives subagent parsing); shape rule overriding the read veto.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: detection

#### Automated

- [x] 1.1 New tests fail on the old code and pass — 797c7c6
- [x] 1.2 pnpm check and gate — 797c7c6

### Phase 2: judging

#### Automated

- [x] 2.1 New tests fail on the old code and pass — 1773c05
- [x] 2.2 pnpm check and gate — 1773c05

### Phase 3: README + audit

#### Automated

- [x] 3.1 pnpm check and gate

#### Manual

- [ ] 3.2 Orchestrator records the real-log audit
