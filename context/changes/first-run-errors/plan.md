# Explain an empty result and a missing directory

## Cause

`main()` in `packages/cli/src/cli.ts` never checks that `--dir` exists. A mistyped path gives the same "No Claude Code sessions found" as a valid repository without sessions, or starts a server with an empty page. Neither the terminal nor the web page says where the logs were searched or what to do next.

A missing directory is not always an error. Logs outlive a deleted or moved repository, and most end-to-end tests read sessions of `/home/user/project`, which does not exist on disk. The check therefore applies only when no session was found.

## Phase 1 — Messages and the missing-directory exit

Write the failing tests first and show them red on the old code.

1. A path counts as missing when `statSync` fails with `ENOENT` or `ENOTDIR`, or when it is not a directory. Any other error keeps today's behaviour.
2. When `--dir` is missing and no session, live or archived, is found for it:
   - server mode: print `lgtm-review: directory does not exist: <dir>` (or `not a directory: <dir>`) on stderr and exit 1 before the server starts. The discovery is the same `discoverRootSessions` call that the list mode uses, and it runs only when the directory is missing, so a normal start costs nothing extra.
   - `--summary`, `--export` and `--archive`: exit 1 as they do today (check `--archive` first and keep its current exit code if it differs), with the same message.
   - `--list` and `--json`: the same message on stderr, stdout unchanged, exit 0 (see change.md).
3. An empty result for an existing directory keeps exit 0 in `--list` and `--json` and names the searched directory and the next step. The first stdout line `No Claude Code sessions found for <dir>` stays. After it, `--list` prints the Claude Code project directory that was searched (`Searched: <projectDir>`) and one line with the next step: run Claude Code in that repository, or pass `--dir` or `--projects-dir`. `--json` keeps stdout as it is.
   - With several worktrees, say that the repository's other worktrees were searched too, without listing them.
   - Unless `--raw` is given, print the home directory in the new lines as `~`, using the helper the CLI already has.
4. Web UI, `packages/web/src/SessionList.tsx`: keep the heading `No sessions found for {data.dir}` exactly, as its own element. Below it add a short paragraph that says that lgtm-review reads the logs Claude Code keeps for this directory, and gives the next step: run Claude Code in this repository and the session appears here, or restart lgtm-review with `--dir` for another repository. It must not claim a location that the API does not send: `SessionsResponse` has only `dir`, and the schema does not change.
5. No new flags. `HELP` stays as it is.

### Tests

- `packages/cli/src/e2e.test.ts`: missing directory in server mode exits 1, prints the message and never prints a URL; a file passed as `--dir`; `--list` and `--json` with a missing directory (exit 0, message on stderr, stdout still valid); an existing empty temporary directory (exit 0, searched directory and next step); a missing directory that has sessions still works in list and server mode.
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
