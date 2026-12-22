# Run the dependency audit in its own workflow

## Cause

`pnpm audit --audit-level=high` is a step of the `check` matrix in `.github/workflows/ci.yml`, before `pnpm check`. A new advisory therefore fails `check (22)` and `check (24)` before any test runs, which hides the test result. Nothing runs the audit between pushes, so an advisory shows up only on the next unrelated push.

## Phase 1 — Separate workflow and Node 26

1. Add `.github/workflows/audit.yml`, name `Audit`, with one job `audit`:
   - triggers: `push` to `main` and `master`, `pull_request`, `schedule` once a week, and `workflow_dispatch`;
   - `permissions: contents: read`; `ubuntu-latest`; `persist-credentials: false` on checkout;
   - the same pinned action SHAs as `ci.yml` (checkout, pnpm setup, Node setup) with Node 22;
   - steps: `pnpm install --frozen-lockfile --ignore-scripts`, then `pnpm audit --audit-level=high`;
   - no `continue-on-error`: a finding must be visible as a failed job.

   A separate file is used because a `schedule` trigger in `ci.yml` would run every other job weekly as well.
2. In `ci.yml`, remove the audit step from `check` and add Node 26 to the matrix: `[22, 24, 26]`. Do not rename a job or change another step. The names `check (22)`, `check (24)`, `e2e`, `coverage` and `other-os (macos-latest)` are required by branch protection.
3. Add a test beside the existing workflow test in `scripts/gate.test.mjs` ("CI gate (S-49)"), without changing existing expectations. It checks with the same text-based approach that `ci.yml` has no `pnpm audit`, that the matrix still has 22 and 24 and now 26, that the required jobs are still there, and that `audit.yml` has the four triggers, read-only permissions and SHA-pinned actions. Show it red on the old workflow.

## Out of scope

Making `audit` or `check (26)` a required check (an owner setting on GitHub), Dependabot, dependency versions, and local `pnpm check`.

## Acceptance

- The new test fails before the workflow change and passes after it.
- Both workflow files parse as YAML; `actionlint` passes if it is installed.
- `pnpm audit --audit-level=high` exits 0 locally.
- `pnpm check` passes on the local Node 26.
- A hosted run is not available before the owner's push; the report says so.

```gate
allow: ^\.github/workflows/(ci|audit)\.yml$
allow: ^scripts/gate\.test\.mjs$
allow: ^context/changes/ci-audit-job/
deps: no
schema: no
```
