# Log handler failures without session content

One phase on `change/server-error-log` in `../lgtm-review-server-error-log`. Follow [AGENTS.md](../../../AGENTS.md) and the [review steps](../../../REVIEW.md). Planning snapshot c268125.

High (`packages/cli/src/server.ts`, `api.ts`) · 2 reviewers + cross-check.

## Problem

Two catch blocks answer 500 and drop the error: `api.ts:636` (`catch { sendJson(…500…) }`) and `server.ts:83` (`handle(…).catch(() => …)`). Someone running `lgtm-review` sees "internal error" in the browser and nothing in the terminal. Only `sessions.ts` has diagnostics, and only under `NODE_DEBUG=lgtm-session`.

## Changes

1. Add one small function (e.g. `logInternalError(route, err)` in `http.ts` or a new `packages/cli/src/log.ts`) that writes a single line to stderr: `lgtm-review: internal error on <route>: <error class>[ <code>]`, where `<route>` is the route template (`/api/sessions/:id/prompts/:n/diff`), never the raw URL, and `<code>` is `err.code` when it is a short `[A-Z_]+` string.
2. Never print `err.message`, `err.stack`, the URL, query, headers or the token: a message can carry file paths and session text. With `NODE_DEBUG=lgtm-server` also print the stack, through `debuglog` like `sessions.ts`.
3. Call it from both catch blocks. Repeated identical lines within one second may be collapsed to one (optional; say what you chose).
4. Tests (in `api.test.ts` / `server.test.ts`): a route that throws an error whose message contains a fake secret and a session path writes exactly one stderr line with the route template and class, and the secret, path and token are absent from stderr. The response stays `500 {"error":"internal error"}`.

## Out of scope

Request logging, log files, log levels, any new dependency.

```gate
allow: ^packages/cli/src/(server|api|http|log)(\.test)?\.ts$
allow: ^context/changes/server-error-log/
deps: no
schema: no
```
