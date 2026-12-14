# Integration review

reviewers: claude-opus-5-5, grok-4.6-medium

Both reviewed 80e1e04 against c268125. The previous seven commits have their own review in context/archive/redact-bare-key/reviews/findings.md. Cross-checks used the patch and targeted Vitest results.

| # | Tag | file:line | Finding | Reviewer | Cross-check | Verdict | Evidence |
|---|---|---|---|---|---|---|---|
| 1 | Important | packages/core/src/node/archive.ts:83 | PID reuse prevents publication | Opus | Grok confirmed | fixed | The original same-PID test copied zero files. Linux boot ID and process start tick distinguish owners. Both PID tests and the paused writer test pass. Unknown identities stay protected. |
| 2 | Important | packages/cli/src/server.test.ts:374 | Wrong API route label | Grok | Opus refuted | rejected | The request supplies Host only. The token check calls deny before createApi. The failing API reply test passes unchanged. |
| 3 | Important | packages/cli/src/log.test.ts:131 | ANSI remnants in stack | Grok | Opus refuted | rejected | stripDroppedControls calls stripAnsi first. Both diagnostic subprocess cases pass, including the fragment assertions. |
| 4 | Nit | packages/core/src/node/archive.ts:61 | Orphan staging directories and advisory lock races | Both | Paused writer and cleanup tests | fixed | Clean only known empty artifacts of dead owners. Document the independent publication claim. |
| 5 | Nit | packages/core/src/node/archive.ts:102 | Release masks publication | Opus | Reproduced by injecting rmdir failure | fixed | Report a separate warning and retain the copy result. |
| 6 | Nit | packages/cli/src/log.ts:9 | Codes with digits and duplicate logging | Both | E2BIG and partial response tests failed first | fixed | Accept uppercase codes with digits. Destroy the partial response without another writeHead. |
| 7 | Nit | packages/cli/src/log.test.ts:88 | Probe cwd, timeout and clock assumptions | Opus | Verified imports of vi and SessionsResponse | fixed | Set cwd and timeout, advance the fake clock in delay and verify the busy warning. |
| 8 | Nit | packages/cli/src/api.test.ts:23 | Generic fixture helpers trust JSON | Grok | Test helpers only | deferred | No runtime validator for arbitrary test payloads. Validate production schemas separately. |
| 9 | Nit | SECURITY.md:11 | Public contact request signals a vulnerability | Grok | K3 requires a fallback | fixed | Prefer an existing private contact and omit the topic in public. |
| 10 | Nit | packages/core/src/redact.ts:1461 | Removed separator assignment | Grok | Reassigned before any read | rejected | The header loop sets expectingSeparator from secretColumns.size. |

The initial review also covered the paused writer, occupied locks, proxy and stack access, and CR redaction. Regression tests cover each case. The lint regex comparison found zero differences across 11 pairs on 69,001 lines from 479 files.

The 15 gate notices cover 8 typed JSON assertions, 3 equivalent regex counts, one explicit undefined input, 2 redaction fixture helper lines and one DOM event cast. All retain their expected results. Array and map accesses use runtime presence checks.
