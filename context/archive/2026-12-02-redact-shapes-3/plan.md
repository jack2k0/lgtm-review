# redact-shapes-3 (S-47) Implementation Plan

## Overview

Roadmap S-47 (v0.6, High) plus YAML block scalars deferred from S-46. Research: `context/changes/redact-shapes-3/research.md` (read it first; all file:line from there). Redaction fails closed.

## Current State Analysis

Measured on `core/dist`: `.pgpass` lines, docker `"auth"`, `SSHPASS=`, `ldapsearch -w`, `htpasswd -b`, `dckr_pat_…`, `?key=`/`&key=`, YAML block scalars under a secret key (`|`, `>`, `|-`, `>-`) leak; `formatText` prints ESC/OSC/BEL; a symlinked `--dir` leaves the physical path in output (`cli.ts:413`); README "Known gaps" is stale.

## Desired End State

- P1: `dckr_pat_` token pattern; `SSHPASS` is a secret word; `isEnvFilePath` also matches `.env-*` and `.env_*`.
- P2: rules for `ldap*` `-w <pw>`, `htpasswd -b <file> <user> <pw>`, `.pgpass` lines by shape (`host:port:db:user:password`, fail closed, research Q2), docker `"auth": "<base64>"`, URL `?key=`/`&key=` values.
- P3: a secret key followed by a block indicator (`|`, `>`, with chomping/indent modifiers and an optional comment) redacts every following more-indented line until a de-indent (blank lines inside continue; cap 200 lines / 8 KB, then redact to the cap); indent kept, content replaced; one count per line; placeholder lines skipped (idempotent).
- P4: the realpath and the logical `--dir` are both redacted (`repoDirs` option in core; `realResolve` at the cli call sites `cli.ts`, `export.ts`, `summary.ts`, `format.ts`).
- P5: `formatText` (redacted mode) strips control characters with the existing `stripDroppedControls` (`export-html.ts:48`); `--raw` stays raw.
- P6: README redaction sections (`packages/cli/README.md` ~232-250): stale gaps removed, new shapes listed, N3 gaps (names under 3 characters, homes outside `/home` and `/Users`), other query params (`sig`, `signature`, `code`, `auth`) and bare `redact()` pretty JSON listed as gaps.
- No existing expectation, label or golden changes.

## What We're NOT Doing (orchestrator decisions 2026-12-02; owner may override)

- `.envrc`: `redact.test.ts:215` asserts `a/.envrc` is not an env file; queued for the owner (ORCHESTRATION).
- Escaping `@`/`#` in `--summary` (`mdText`): would change the golden `scoped-checks.summary.md:40` (`@acme/web`); queued for the owner.
- No N3 code change (documented only); only `key` among query params; no schema change, no new dependency.

## Phases (each: tests first, `pnpm check`, gate, commit)

1. P1 tokens and env — `packages/core/src/redact.ts`, `redact.test.ts`, `packages/cli/src/redact-corpus.test.ts`.
2. P2 command and file shapes — `redact.ts` + core/cli corpus tests; run `redact.perf.test.ts`. Benign negatives: `ldapsearch -W` (prompt), `htpasswd -c file user` (no -b), a `host:5432:db:user:*` with `*`, `?keyword=`, `"authors":`.
3. P3 block scalars — `redact.ts` (`redactNextLine` ~1031 regex + branch near ~1065-1120), `redact.test.ts`, `packages/cli/src/redact-multiline-corpus.test.ts`. Negatives: `description: |`, `secret_key_file: |`.
4. P4 paths — `redact.ts` (`repoDirs`), `packages/cli/src/{cli,export,summary,format}.ts`, a symlinked-`--dir` test.
5. P5 display — `packages/cli/src/format.ts` (+ test).
6. P6 docs — `packages/cli/README.md`.

#### Automated Verification (each phase):

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

```gate
allow: ^packages/core/src/(redact|index)(\.test|\.perf\.test)?\.ts$
allow: ^packages/cli/src/(cli|export|summary|format|paths)(\.test)?\.ts$
allow: ^packages/cli/src/redact-(shapes-corpus|multiline-corpus|outputs)\.test\.ts$
allow: ^packages/core/src/redact-corpus\.test\.ts$
allow: ^packages/cli/src/api(\.test)?\.ts$
allow: ^packages/core/src/llm-input(\.test)?\.ts$
allow: ^packages/cli/src/llm(\.test)?\.ts$
allow: ^packages/cli/README\.md$
allow: ^context/(changes|archive)/redact-shapes-3/
deps: no
schema: no
```

## Plan review (agy Neon, 2026-12-02): APPROVE WITH CHANGES, all findings accepted (`reviews/plan-review-agy.md`). These override the text above.

1. Corpus files are `packages/core/src/redact-corpus.test.ts` and `packages/cli/src/redact-shapes-corpus.test.ts` (gate updated).
2. Block scalars: the block branch runs before the blank-line skip (`password: |\n\n  V` redacted); the key must be at line start (optional `- `) with `:`; key indent measured with tab expansion at the key's own line; no cap (the walk is linear) — document it; blank lines stay as they are and are not counted; CRLF preserved; stop before a de-indented sibling; placeholder lines skipped.
3. `.pgpass`: host = hostname/IP/`*` (no `/`), port = `*` or 1..65535 without leading zeros, `\:` escapes in fields 1-4, password may contain spaces. Negatives: `index.ts:42:5:err:msg`, a MAC, IPv6, `2026-12-02T09:04:42:a:b`.
4. docker `"auth"`: base64 of length ≥ 12, `% 4 === 0`, decodes to text containing `:` (negative: `"auth": "basicAuthentication"`). htpasswd: `-b`, `-nb`, `-bn`, `-C <cost>`, quoted passwords. ldap: `-w<pw>`, `-w <pw>`, quotes, `ldappasswd -s`/`-a`, flag scan bounded to 300 chars and stopping at `; | & \n`; `grep -w` is not touched. `?key=`: runs after TOKEN_PATTERNS (`redact.test.ts:65` unchanged), case-insensitive, `=` allowed inside the value, `&amp;key=` and `\u0026key=`.
5. P4 also plumbs `repoDirs` into `packages/cli/src/api.ts` (server mode) and worktree roots; replacement longest-first, deduped. P5 strips controls BEFORE redaction on every untrusted `formatText` field, before colouring; C1 and bidi controls included.
6. Tests also: P2 benign negatives above; P4 symlinked `--dir` across `--list`, `--json`, `--summary`, `--export`; P5 a token split by NUL/ESC; P2/P3 adversarial inputs in `redact.perf.test.ts`.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: tokens and env

#### Automated

- [x] 1.1 New tests fail on the old code and pass
- [x] 1.2 pnpm check and gate

### Phase 2: command and file shapes

#### Automated

- [x] 2.1 New tests fail on the old code and pass
- [x] 2.2 pnpm check and gate

### Phase 3: block scalars

#### Automated

- [x] 3.1 New tests fail on the old code and pass
- [x] 3.2 pnpm check and gate

### Phase 4: paths

#### Automated

- [x] 4.1 New tests fail on the old code and pass
- [x] 4.2 pnpm check and gate

### Phase 5: display

#### Automated

- [x] 5.1 New tests fail on the old code and pass
- [x] 5.2 pnpm check and gate

### Phase 6: docs

#### Automated

- [x] 6.1 pnpm check and gate
