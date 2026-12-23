# Exit 1 for a missing directory in --list and --json

## Cause

`--list` and `--json` with a `--dir` that does not exist and has no sessions print the message on stderr but exit 0, unlike every other mode.

## Phase 1

- `main()` in `packages/cli/src/cli.ts` returns 1 there. Stdout stays the same: `--json` still prints a valid empty result, `--list` its first line. An existing directory without sessions keeps exit 0, and a missing directory with a live or archived session keeps working.
- Expectations: the status in "no sessions => message, exit 0" (approved by the owner, `change.md`) and the three statuses that `first-run-errors` added for the same behaviour, in "a path below a regular file" and "--list and --json of a missing directory". The two test names change with them. Nothing else in the tests changes.
- `packages/cli/README.md`: the sentence about the exit code.

## Acceptance

- The changed expectations fail on the old code and pass after the change; `pnpm check` passes.

```gate
allow: ^packages/cli/src/cli\.ts$
allow: ^packages/cli/src/e2e\.test\.ts$
allow: ^packages/cli/README\.md$
allow: ^context/changes/missing-dir-exit/
deps: no
schema: no
```
