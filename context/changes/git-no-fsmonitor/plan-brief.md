# git-no-fsmonitor (S-52) — Plan Brief

> Full plan: `context/changes/git-no-fsmonitor/plan.md`

## What & Why

A repo passed as `--dir` can make our read-only git calls run a program named in its own `.git/config` (`core.fsmonitor` on `status`/`ls-files`; likely also filter drivers on `status`). Untrusted branch names from logs reach git arguments and notes. Guardrail: git read-only, fixed arguments.

## Key Decisions Made

- One exported `GIT_SAFE_ARGS` (`--no-optional-locks -c core.fsmonitor=false -c protocol.allow=never`) used by all three git spawns (`runGit`, `listWorktrees`, `listFiles`); `listWorktrees` added beyond the roadmap note.
- No `core.hooksPath` override: no command we run fires hooks.
- Filter drivers: proven by a repro test first (Phase 2); then disabled per driver name read via `git config --get-regexp`; a name that cannot be expressed as `-c` key makes us skip `status` with a note (fail closed). `--ignore-submodules=dirty` on status.
- R19: branch starting with `-` never reaches git; note uses `cutForDisplay`.

## Phases at a Glance

1. Fixed flags on every git call + R19, marker tests.
2. Filter drivers + submodules in `git status`, test first; drop the fix if the repro does not reproduce.

## Open Risks & Assumptions

- Git version differences in how empty filter values are treated; covered by the real-git test on the host git (2.55).
- `protocol.allow=never` makes lazy fetch fail in partial clones: `log` then returns null and the crosscheck says so (acceptable, no network from a read-only tool).
