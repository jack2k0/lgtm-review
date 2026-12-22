# Explain an empty result and a missing directory

## Cause

`main()` in `packages/cli/src/cli.ts` never checks that `--dir` exists. A mistyped path gives the same "No Claude Code sessions found" as a valid repository without sessions, or starts a server with an empty page. Neither the terminal nor the web page says where the logs were searched or what to do next.

A missing directory is not always an error. Logs outlive a deleted or moved repository, and most end-to-end tests read sessions of `/home/user/project`, which does not exist on disk. The check therefore applies only when no session was found.

## Phase 1 — Messages and the missing-directory exit

Write the failing tests first and show them red on the old code.

1. `--dir` counts as missing when `statSync` fails with `ENOENT` or `ENOTDIR`. Everything else keeps today's behaviour, also a path that is an existing regular file: `packages/cli/src/llm.test.ts` ("cache is disabled when checkout marker inspection fails") starts the server with one and expects exit 0.
2. One check in `main()`, right after the session roots are known and before the title-cache setup and every mode. It runs only when the directory is missing, so a normal start costs nothing extra. It calls `discoverRootSessions` with the error handling the list mode has today: `ENOENT` means no sessions, any other error prints `lgtm-review: cannot read <projectDir>: <message>` and exits 1. Share that code with the list mode instead of copying it. When a session is found, live or archived, everything goes on as today. When none is found, print `lgtm-review: directory does not exist: <dir>` on stderr, and:
   - server mode, `--summary`, `--export` and `--archive` exit 1 there. No server starts, no cache warning appears, and no archive directory is created. If an existing expectation needs the old "no Claude Code sessions found" line, print it after the new one.
   - `--list` and `--json` go on as today: stdout unchanged, exit 0 (see change.md).
3. An empty result for an existing directory keeps exit 0 in `--list` and `--json`. The first stdout line `No Claude Code sessions found for <dir>` stays. After it, `--list` prints `Searched: <projectDir>` and one line with the next step: run Claude Code in that repository, or pass `--dir` or `--projects-dir`. With several session roots, it says that the repository's other worktrees were searched too, without listing them. Paths are printed as the first line prints `<dir>` today, without a new shortening rule. `--json` keeps both stdout and stderr as they are.
4. Web UI, `packages/web/src/SessionList.tsx`: keep the heading `No sessions found for {data.dir}` exactly, as its own element. Below it add a short paragraph that says that lgtm-review reads the logs Claude Code keeps for this directory, and gives the next step: run Claude Code in this repository and the session appears here, or restart lgtm-review with `--dir` for another repository. It must not claim a location that the API does not send: `SessionsResponse` has only `dir`, and the schema does not change.
5. No new flags. `HELP` stays as it is.

### Tests

- `packages/cli/src/e2e.test.ts`: a missing directory in server mode exits 1, prints the message and never prints a URL, also with `--llm-url` (no cache warning); a path below a regular file (`<file>/child`); `--summary`, `--export` and `--archive` exit 1 with the message, and `--archive` creates nothing; `--list` and `--json` with a missing directory (exit 0, message on stderr, stdout still valid); an existing empty temporary directory (exit 0, searched directory and next step; `--json` with empty stderr); an empty repository with a second worktree; a missing directory with a live session and one with only an archived session still work in list and server mode. Cases may live in `export.test.ts` and `archive.test.ts` where the helpers are.
- `packages/web/src/SessionList.test.tsx`: the empty state shows the next step, and a list with sessions does not.
- `packages/web/e2e/walk.spec.ts` already covers the narrow layout of the empty list; do not change it, and run it if Chromium is available.

### Documentation

`packages/cli/README.md`: one or two sentences about the missing directory and the empty result, where the exit codes or `--dir` are described.

## Out of scope

New flags, `--doctor`, `--demo`, schema changes, exit codes of other errors, and the protected expectation in `e2e.test.ts`.

## Acceptance

- The new tests fail on the old code and pass after the change; no existing expectation changes.
- `pnpm check` passes.

```gate
allow: ^packages/cli/src/(cli|export)\.ts$
allow: ^packages/cli/src/(e2e|export|archive)\.test\.ts$
allow: ^packages/web/src/SessionList(\.test)?\.tsx$
allow: ^packages/web/src/styles\.css$
allow: ^packages/cli/README\.md$
allow: ^context/changes/first-run-errors/
deps: no
schema: no
```
