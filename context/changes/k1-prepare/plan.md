# Build the private K1 snapshot

The input contract is in `context/changes/k1-sampling/plan.md` and in `draw()` in `scripts/k1-sample.mjs`. The snapshot holds metadata only: no prompt text, no commands, no paths of edited files, no statuses and no predictions.

## Phase 1 — `scripts/audit/k1-prepare.py`

Python 3 standard library only, started with `python3 -I`. Reuse `load`, `user_prompt_kind` and the file discovery of `scripts/audit/truth.py` where they fit (with `-I`, load the module by its path next to the script). It must not call the CLI and must not use any status or reason that `truth.py` derives.

`python3 -I scripts/audit/k1-prepare.py --as-of 2026-12-25T22:33:49Z --tuned <file> --out <file> [--projects-dir <dir>]`

1. `--as-of` must be one of the four preregistered cutoffs (18 and 25 December 2026, 1 and 8 January 2027, 22:33:49 UTC) and must not be in the future.
2. Read every session file of every project, including sessions from before the window, because historical relatives make a family ineligible. For each session write:
   - `project` and `id`; `started` (first timestamp) and `written` (the latest of the last timestamp and the modification time, subagent files included), in epoch milliseconds;
   - `prompts`: the UUIDs of all human prompts in file order, including inactive ones and ones the CLI would leave out; `tools`: the distinct tool names used by the session and its subagents;
   - `family`: sessions that share a prompt UUID, directly or through other sessions, form one family. Its name is the id of its earliest session, and all members carry the project of that session, so that a fork in another worktree does not invalidate the frame;
   - `copied`: every prompt UUID that also occurs in an earlier session of the family (earlier `started`, then smaller id, the same order as in `draw()`);
   - `tuned`: true for every session id listed in the `--tuned` file (one id per line, `#` comments). The option is required, and an empty file is allowed. An id that matches no session is an error, so a typing mistake cannot pass unnoticed.
3. `capturedAt` is the real time after the last file was read. The script never accepts it as an argument.
4. Leave `cTarget` out, which means a full census of stratum C, and say so in the output.
5. Anything that cannot be read or parsed is counted. An unreadable file, a session without a timestamp or a repeated session id stops the run with exit 1 and a count, without a file name. A malformed last line of a file that is still being written is tolerated and counted. A session without prompts is left out and counted.
6. `--out`: create it with mode 0600 and never overwrite. Refuse a path inside any Git checkout or inside the projects directory (resolve symlinks first).
7. Stdout and stderr show counts only: files, sessions, families, prompts, tuned sessions, exclusions, malformed lines, lateness (hours between the cutoff and the capture) and the SHA-256 of the snapshot. When the capture is more than 24 hours late, add that the preregistration asks for a review before use. No ids, project names or paths.

`scripts/audit/README.md` gets a section with the exact commands of the owner's procedure: create a private directory, run the preparer, run `node scripts/k1-sample.mjs < snapshot.json`, store `draw(snapshot).selected` and its digest in the private directory with mode 0600, and record the hashes.

### Tests

`scripts/audit/k1-prepare.test.mjs` (`node --test`), on synthetic logs in a temporary directory: a fork chain across two projects; copied prompts; an Agent call only inside a subagent; a tuned session; an unknown tuned id; an active session (written after the cutoff); a historical relative; a repeated session id; a malformed last line and a malformed middle line; file mode, no overwrite, refusal inside a checkout; a future or unregistered cutoff. Feed the result to `draw()` and check the counts. Check that stdout and stderr contain no id, project name, path or prompt text of the fixture, and that the snapshot has no keys beyond the contract.

Run the test with the existing audit tests only if the root `check` script picks it up by a pattern. Do not edit `package.json`; report how to run it.

## Out of scope

Running on real logs, the annotation tool, the estimator, the sampler, the preregistration, `truth.py` itself, dependencies and CI.

## Acceptance

- `node --test scripts/audit/k1-prepare.test.mjs scripts/audit/audit.test.mjs scripts/k1-sample.test.mjs` passes.
- `draw()` accepts the synthetic snapshot without changes to the sampler.
- `pnpm check` passes.

```gate
allow: ^scripts/audit/k1-prepare(\.test)?\.(py|mjs)$
allow: ^scripts/audit/README\.md$
allow: ^context/changes/k1-prepare/
deps: no
schema: no
```
