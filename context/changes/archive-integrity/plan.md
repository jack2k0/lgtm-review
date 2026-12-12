# S-57 archive integrity

## Overview

Keep archived sessions readable when a source shrinks during copy or multiple CLI processes archive to the same destination. Protect the checkout when the CLI starts in a subdirectory.

## Current State Analysis

The archive compares the destination with the initial source stat, renames the streamed temporary file unconditionally, and reports the initial source size. The CLI protects the session roots as listed, so a checkout sibling can fall outside the write guards when `--dir` names a subdirectory. The shared Git toplevel helper trims path output and inherits Git settings that can redirect repository discovery.

## Desired End State

A short copy cannot replace a prior archive. Concurrent writers preserve the longest complete copy. Retrying after a failed copy can archive the recovered source. Archive and title-cache guards cover the original session roots and the physical checkout, while session discovery continues to use the selected directory and existing worktree behavior.

## Phase 1: Archive copy and checkout guard

### Archive publication

- Measure the finished temp file and reject a copy shorter than the initial source stat. Record actual bytes written and set timestamps on the temporary file before publication. Stream at most the initial length so appends during the copy remain eligible for a later retry.
- Prepare the copy outside the lock. Acquire a per-destination filesystem lock exclusively before rechecking the destination and renaming the complete temp file. Keep both operations under the same lock across CLI processes. Refuse on unexpected errors, remove locks owned by this attempt after completion or ordinary errors, and time out with a diagnostic when another writer's lock persists. On timeout, remove this attempt's temp file and preserve the destination and the other writer's lock. An uncatchable process exit may leave a stale lock and subsequent runs report it until it is removed.
- Make creation of archive subdirectories tolerate another writer creating the directory first and check it remains a directory.

### Checkout write guards

- In `packages/cli/src/cli.ts`, share the protected-root lookup between archive and title-cache setup. Keep every original `SessionRoot.dir`, including the exact selected `--dir`, and add the nearest physical checkout ancestor of the first root when found. Additional session roots are already listed as worktree roots. Reuse `realResolve` and the existing destination containment guards. Give the LLM startup check and the cache write-time check the same protected root set.
- Starting from the canonical path of the first root, inspect each ancestor for a `.git` entry, stopping at the first match or the filesystem root. A directory, a regular Git file used by linked worktrees and separate Git directories, or a symlink marker establishes the cutoff. The marker's location defines the checkout boundary. Its contents and any target path play no role in this lookup. Preserve directory names exactly, including trailing whitespace. This guard uses the physical ancestor chain, independent of Git command output, repository configuration and environment variables. Leave Git-based session and worktree discovery as it is.
- Continue upward on a missing entry (`ENOENT`). If all markers are absent, keep the original roots. If canonicalization or inspection fails for any other reason, including an unexpected marker type, report that the checkout boundary could not be checked. Archive exits with status 1 before writing, and LLM server mode warns, disables the cache and continues startup.

### Synthetic regressions

- Verify that a source shortened after its initial stat leaves the prior archive intact, and that retry publishes the recovered source. Verify that appending during copy preserves agreement between byte counts and content and that a later retry sees the append. In the concurrent-writer test, suspend the shorter copy after its initial comparison, publish the longer copy, then release the shorter copy and verify it preserves the longer result.
- Add a held-lock test using the real per-destination lock entry pre-created as if another process owns it. Exercise the contention timeout with a test-controlled monotonic clock and retry delay. Verify the attempted writer reports the busy lock, copies zero bytes, leaves the previous destination byte-for-byte intact, preserves the held lock, and cleans up its own temp file. Release the held lock and retry the same operation. Verify the complete copy, actual byte count, and absence of leftover temporary or lock entries. Drive the test through filesystem state and controlled scheduling without wall-clock timing assertions.
- Through the archive and LLM CLI entry points, cover destinations in a checkout sibling of a nested `--dir`, including a checkout with trailing whitespace in its name where supported and a valid unrelated Git directory and work tree supplied via environment. Verify archive refuses before creating anything and LLM disables its cache and still starts. Cover a symlinked `--dir` resolving into a checkout with a linked-worktree-style `.git` file, and verify the nearest marker wins for nested checkouts. Also cover a non-checkout `--dir` with redirected Git lookup, verifying that an in-directory destination is still refused, and a valid destination outside the protected roots. Exercise an unexpected filesystem lookup error and assert the guard-specific refusal and warning behavior.

### Verification

Run the new regressions against the prior source and verify the failure signal for each fixed bug. Run `pnpm check` and `node scripts/gate.mjs --base main --plan context/changes/archive-integrity/plan.md` before committing the implementation.

### Scope

The main-relative gate includes the prerequisite S-48 paths listed below. S-57 edits the two archive and CLI implementation files, their existing archive and LLM test files, and its own context. Preserve existing test expectations, schema and dependencies.

```gate
allow: ^packages/core/src/node/archive(\.test)?\.ts$
allow: ^packages/cli/src/(paths|export|cli|llm|archive|api)(\.test)?\.ts$
allow: ^packages/cli/src/e2e\.test\.ts$
allow: ^context/(changes|archive)/(archive-integrity|paths-inside)/
deps: no
schema: no
```

## Progress

### Phase 1: Archive copy and checkout guard

#### Automated

- [x] 1.1 Synthetic regressions reproduce the prior failures
- [x] 1.2 Synthetic regressions, pnpm check and plan gate pass
