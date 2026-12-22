# Build the private K1 snapshot

The input contract is in `context/changes/k1-sampling/plan.md` and in `draw()` in `scripts/k1-sample.mjs`. The snapshot holds metadata only: no prompt text, no commands, no paths of edited files, no statuses and no predictions.

## Phase 1 — `scripts/audit/k1-prepare.py`

Python 3 standard library only, started with `python3 -I`. From `scripts/audit/truth.py` reuse only `user_prompt_kind`, loaded by its path next to the script, and skip records whose `message` is not an object before calling it. Write a strict line reader and an `os.scandir` discovery here: `load()` in `truth.py` drops malformed lines silently, and `glob` hides unreadable directories. The script must not call the CLI and must not use any status or reason that `truth.py` derives.

`python3 -I scripts/audit/k1-prepare.py --as-of 2026-12-25T22:33:49Z --tuned <file> --out <file> [--projects-dir <dir>]`

1. `--as-of` must be one of the four preregistered cutoffs (18 and 25 December 2026, 1 and 8 January 2027, 22:33:49 UTC) and must not be in the future.
2. Read every session file of every project, including sessions from before the window, because historical relatives make a family ineligible. For each session write:
   - `project` and `id`; `started`: the earliest parsed timestamp of the session file; `written`: the latest of all parsed timestamps and the modification times of the session file and its subagent files. All in whole epoch milliseconds, rounded down;
   - `prompts`: the UUIDs of all human prompts in file order, without repeats, including inactive ones and ones the CLI would leave out. A human prompt without a non-blank string UUID stops the run; never invent an id. `tools`: the distinct non-blank tool names used by the session and its subagents;
   - `family`: sessions that share a prompt UUID, directly or through other sessions, form one family. Its name is the id of its root, and all members carry the project of the root, so that a fork in another worktree does not invalidate the frame;
   - `copied`: every prompt UUID that also occurs in a session of the family that comes earlier in the ownership order;
   - `tuned`: true for every session id listed in the `--tuned` file (one id per line, `#` comments). The option is required, and an empty file is allowed. An id that matches no session is an error, so a typing mistake cannot pass unnoticed.

   **Ownership order.** A fork copies the first records of its source, so both share the same first timestamp and an order by id would often pick the fork. Use one order for the family root and for `copied`, the same as `ownershipRanks` in `packages/core/src/inherit.ts`: earlier `started` first; among equal ones a session whose prompt set is a strict subset of another comes before it; then the smaller id.
3. `capturedAt` is the real time after the last file was read, rounded down. The script never accepts it as an argument or an environment variable. A session with `written` later than `capturedAt` stops the run.
4. Leave `cTarget` out, which means a full census of stratum C, and say so in the output.
5. Failure rules, in this order. Everything is reported as a count, without a file name:
   - an unreadable directory, session file or subagent file, or a session id that occurs twice, stops the run with exit 1;
   - a malformed line (invalid JSON or not an object) stops the run with exit 1, unless it is the last non-empty line of a file modified later than 30 minutes before the cutoff. Such a file is not eligible anyway; the line is tolerated and counted;
   - a session without human prompts, including an empty file, is left out and counted;
   - a session with prompts but without a usable timestamp stops the run with exit 1.
6. `--out`: create it with mode 0600 and never overwrite. Refuse a path inside any Git checkout or inside the projects directory (resolve symlinks first).
7. Stdout and stderr show counts only: files, sessions, families, prompts, tuned sessions, exclusions, malformed lines, lateness (hours between the cutoff and the capture) and the SHA-256 of the snapshot. When the capture is more than 24 hours late, add that the preregistration asks for a review before use. No ids, project names or paths.

`scripts/audit/README.md` gets a section with the exact commands of the owner's procedure: create a private directory, run the preparer, run `node scripts/k1-sample.mjs < snapshot.json`, store `draw(snapshot).selected` and its digest in the private directory, and record the hashes. The sampler prints only aggregate counts, so give an exact Node command that imports `draw` and writes the selection with `{ mode: 0o600, flag: "wx" }`.

### Tests

`scripts/audit/k1-prepare.test.mjs` (`node --test`), on synthetic logs in a temporary directory: a fork chain across two projects; copied prompts; an Agent call only inside a subagent; a tuned session; an unknown tuned id; an active session (written after the cutoff); a historical relative; a repeated session id; a malformed last line and a malformed middle line; file mode, no overwrite, refusal inside a checkout; an unregistered cutoff; a fork with the same `started` as its source and a smaller id (`draw()` must keep the source); refusal of `--out` inside the projects directory and through a symlink; no output file after exit 1; an unreadable file; prompts without a timestamp; a session without prompts. An internal function takes the current time as a parameter, so that a future cutoff and both sides of the 24-hour limit are tested without the clock; no option or environment variable reaches it. Feed the result to `draw()` and check the counts. Check that stdout and stderr contain no id, project name, path or prompt text of the fixture, and that the snapshot has no keys beyond the contract.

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
