# check-runners (S-50) Implementation Plan

## Overview

Roadmap S-50 (v0.6, High + real-log audit), M5. More test runners count as checks, and container/tool wrappers are stripped. Owner decision 2026-11-18: only new runners; the configurable-patterns promise is removed from the PRD (FR-002). Research: `context/changes/check-runners/research.md` (read it first; all file:line from there).

## Current State Analysis

None of rspec, tox, nox, `mix test`, `swift test`, ctest, `bazel test`, mocha, `playwright test`, `cypress run`, phpunit is recognised. No docker/bundle/hatch/`yarn workspace` handling. FR-002 (`prd.md:80`) still says "check patterns configurable". Real logs: rspec 1, tox 3, nox 2, mix test 4, swift test 3, ctest 3, mocha 6, phpunit 6, others 0; bundle exec 5, docker exec 259 (none wrapping a runner).

## Desired End State

- Wrappers stripped in `walkPrefixes`/`stripWrapper` (`check-patterns-classify.ts` ~154-198): `docker compose exec|run [opts] <svc>`, `docker exec [opts] <ctr>`, `bundle exec`, `hatch run [env:]`; options with values skipped safely; after a container wrapper, one level of `sh|bash -c "<cmd>"` is unwrapped (quoted, no nesting). Container scope: inner roots kept, but `-w/--workdir/--project-directory` makes the scope whole (documented: does not prove the container saw the edits).
- `yarn workspace <w> <script>` handled in the four package-manager parsers (research §2), so `yarn workspace web lint --fix` is not a check and `yarn workspace web test` stays scope `null` (`check-patterns.test.ts:625` unchanged).
- Runners recognised with family, scope args and no-op flags per research §2 table: `mix test` (not `mix test.coverage`, `mix compile`), `bazel test` (only `--opt=value` startup flags before `test`; not `bazel build`), `playwright test` (not `install`, `show-report`, `--ui`), `cypress run` (not `open`; `--headed` is a check), mocha (not `--watch`), phpunit (not `--list-*`), ctest (not `-N`), tox (not `-l`, `config`), nox (not `-l`), rspec, `swift test`.
- Failure signals added only for: tox (`FAIL code`, `evaluation failed`), nox (`Session … failed`), mocha/cypress (`N failing`), phpunit (`FAILURES!`, `Tests: … Failures:`), swift (`Test Suite … failed`).
- `cypress run --key <v>` value is a secret option (`SECRET_VALUE_OPTS`, `check-patterns-classify.ts:78`).
- FR-002 in `prd.md` reworded (no configurable patterns; the list of recognised runners is code). README runner list updated.
- No existing expectation, label or golden changes. Real-log audit: transition pairs counted; every change attributed to a runner.

## What We're NOT Doing (orchestrator decisions 2026-12-02)

- `docker run`, podman, nerdctl; `rake`, `rails test`, `composer test`, `pest`, `php artisan test`, `hatch test`; configurable patterns.
- A redaction rule for `--key` in `redact.ts` (S-56/S-47 territory; noted in README gaps if still open after S-47).

## Phases (each: tests first, `pnpm check`, gate, commit)

1. PRD FR-002 reword + wrappers + `yarn workspace` — `context/foundation/prd.md`, `check-patterns-classify.ts`, `check-patterns-scope.ts`, tests.
2. tox, nox, mocha, playwright, cypress — classify, family, scope, signals, tests.
3. rspec, mix, swift, ctest, bazel, phpunit — same.
4. README + audit (orchestrator runs the audit).

#### Automated Verification (each phase):

- New tests fail on the old code and pass.
- `pnpm check` exits 0; gate exits 0 or 2 with each item explained.

```gate
allow: ^packages/core/src/(check-patterns|check-patterns-classify|check-patterns-family|check-patterns-scope|check-patterns-segments|check-patterns-evidence|analyze)(\.test)?\.ts$
allow: ^packages/cli/README\.md$
allow: ^context/foundation/prd\.md$
allow: ^context/(changes|archive)/check-runners/
deps: no
schema: no
```

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: PRD, wrappers, yarn workspace

#### Automated

- [ ] 1.1 New tests fail on the old code and pass
- [ ] 1.2 pnpm check and gate

### Phase 2: tox, nox, mocha, playwright, cypress

#### Automated

- [ ] 2.1 New tests fail on the old code and pass
- [ ] 2.2 pnpm check and gate

### Phase 3: rspec, mix, swift, ctest, bazel, phpunit

#### Automated

- [ ] 3.1 New tests fail on the old code and pass
- [ ] 3.2 pnpm check and gate

### Phase 4: README and audit

#### Automated

- [ ] 4.1 pnpm check and gate

#### Manual

- [ ] 4.2 Orchestrator records the real-log audit
