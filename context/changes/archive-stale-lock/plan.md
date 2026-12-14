# Recover a stale archive publication lock

One phase on `change/archive-stale-lock` in `../lgtm-review-archive-stale-lock`. Follow [AGENTS.md](../../../AGENTS.md) and the [review steps](../../../REVIEW.md). Planning snapshot c268125; record the actual base SHA.

High (`packages/core/src/node/archive.ts`) · 2 reviewers + cross-check.

## Problem

`acquireDestinationLock` (`archive.ts:51`) creates `<dest>.publish-lock` with `mkdir` and `rmdir`s it in a `finally`. If the process dies between the two (SIGKILL, power loss, OOM), the directory stays forever: every later `--archive` run waits 2 s, warns `archive publication lock is busy` and never updates that session again. Nothing removes it. The lock is held only for one `lstat` + `rename` (milliseconds), so a lock directory older than a minute cannot belong to a live publisher.

## Changes

1. First write a failing test in `archive.test.ts`: a lock directory whose mtime is set (with `utimesSync`) well into the past is recovered, the copy is published, and a warning names the recovered stale lock. Run it on the old code and quote the failure in the report.
2. In `acquireDestinationLock`, on `EEXIST` `lstat` the lock. If it is a directory and its `mtimeMs` is older than a constant `STALE_LOCK_MS = 60_000`, claim it atomically: `rename` it to `<lock>.stale-<pid>-<random>` and then `rmdir` that name; only the process whose `rename` succeeded continues, everyone else retries the normal loop. Never `rmdir` the lock path directly after a staleness check (two processes could both judge it stale and one would remove the other's fresh lock).
3. If the lock path is not a directory (file, symlink), do not touch it: keep today's busy/failed behaviour. Never follow a symlink.
4. Report recovery through `result.warnings` (the lock function returns whether it recovered, or takes a callback), wording without file content.

## Must stay true

- The existing test "a held publication lock preserves the archive, cleans up and allows retry" passes unchanged (its lock is fresh).
- No new file lands outside the archive directory; the stale name sits next to the lock and is removed.
- Add a test for the race in step 2: two concurrent `archiveSessions` calls against one stale lock publish exactly once and leave no `*.publish-lock*` entries.

```gate
allow: ^packages/core/src/node/archive(\.test)?\.ts$
allow: ^context/changes/archive-stale-lock/
deps: no
schema: no
```
