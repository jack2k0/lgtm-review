# Move osUsernames out of export.ts and share the whitespace collapse

One phase on `change/cleanup-v06` in `../lgtm-review-cleanup-v06`, base `14019a3`. High (`redact.ts`, `format.ts`, `summary.ts`, `api.ts`, `cli.ts`, `export.ts`) · 2 reviewers + cross-check. No behaviour change.

## Problem

- `osUsernames` lives in `packages/cli/src/export.ts`, so `format.ts`, `summary.ts`, `api.ts` and `cli.ts` import the whole export module to get a user name helper.
- Three functions are called `oneLine` and differ silently: `core/steps.ts` redacts before the cut, `core/play.ts` and `cli/format.ts` do not. The last two repeat the body of the private `collapseWs` in `redact.ts`.

## Changes

1. New `packages/cli/src/usernames.ts` with `osUsernames`, moved unchanged with its comment. Update the imports in `format.ts`, `summary.ts`, `api.ts`, `cli.ts`, `export.ts`, and the import line (only that line) in `api.titles.test.ts`. No re-export from `export.ts`; drop its unused `userInfo` import.
2. Export `collapseWs` from `redact.ts` and `packages/core/src/index.ts`, with a comment: it does not redact.
3. `play.ts`: rename the local `oneLine` to `collapseAndCut`, body `cutForDisplay(collapseWs(s), max, "", Infinity)`. `format.ts`: delete `oneLine`; its two callers use `cutForDisplay(collapseWs(…), n)`. `steps.ts` `oneLine` stays, with a comment that it redacts first.

## Must stay true

- The arguments of every `cutForDisplay` call stay as they are: `format.ts` keeps the default ellipsis and word window, `play.ts` keeps `""` and `Infinity`.
- No test expectation, golden file or demo output changes. No new test: the existing suites cover the outputs, and there is no bug to reproduce.

## Out of scope

`Story` in `index.ts` and its test, `parse.ts`, `schema.ts`, `analyze.ts`, any other refactor.

```gate
allow: ^packages/cli/src/(usernames|format|summary|api|cli|export)\.ts$
allow: ^packages/cli/src/api\.titles\.test\.ts$
allow: ^packages/core/src/(redact|index|play|steps)\.ts$
allow: ^context/changes/cleanup-v06/
deps: no
schema: no
```
