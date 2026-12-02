# S-54 status-launch-edge: research (read-only, main @ b0050b7)

Goal: an edit made while a check was running is not covered by that check. Paths are under `packages/core/src/` unless noted. No real logs read; fixtures only. Source rows: roadmap note S-54 (`context/foundation/roadmap.md:512`), review row R6 of `docs/review-2026-12-01.md`.

## 1. Current rule

Coverage is one number per check, `CheckRec.coveredSeq` (`analyze.ts:103-107`), compared with the edit's `seq` (`EditRec.seq`, `analyze.ts:82-84`: "position when the edit **result** arrived"). Edit is covered when `coveredSeq > edit.seq` (`analyze.ts:449` `lastEdit`, `:477`, `:487`, `:555`).

Who sets `coveredSeq`:
- Launch: `coveredSeq: seq` at `tool_use` (`analyze.ts:754`, `useSeq: seq` at `:752`).
- **Foreground completion overwrites it with the result seq**: `:844` (error exit), `:852` (exit 0). Signal stop `:837` sets only `resultSeq`.
- Background: never overwritten. The launch result sets nothing (`:898-902`), `onNotification` sets `resultSeq` only (`:654`), so `coveredSeq` stays at launch. This is why `analyze.test.ts:637` (edit between bg launch and notification is not covered) already passes.

Other readers of `coveredSeq` (all follow the change automatically): `lastCheckSeq` (`:217-221`, feeds hint `unchecked-edit`, `hints.ts:326,416`), `lastCompleted` pick (`:471-474`), `hiddenFailure` (`:431-446`), `docsAfter`/`nonCodeAfter` (`:498-499`), `scopeGaps` (`scope.ts:205,230`), `supersedes` (`:521-532`), `afterEdits` (`:555`).

Event clock: one global `seq++` per event (`:708`, `:712`); the notification also takes a seq (`:708`). Subagent events are merged into the host stream by timestamp (`subagents.ts:10`, ties host first), so subagent launch/result positions are ts-ordered.

Failing sequence (foreground, parallel tool blocks, or any stream where the edit result lands before the check result):
```
1 tool_use  Bash "pnpm test"   check.useSeq=1
2 tool_use  Edit src/a.ts
3 tool_result Edit             EditRec.seq=3   (edit lands while test runs)
4 tool_result Bash exit 0      coveredSeq=4  (:852)
```
`4 > 3` so `checked` ("pnpm test passed after last edit"). The test ran on the old file. With the edit result after the check result it is correctly `unchecked`. Today only background checks are safe. Real streams where it matters: parallel tool_use blocks in one assistant message (each result is its own event), subagent checks merged by ts.

## 2. Minimal change

1. `analyze.ts:844` and `:852`: stop assigning `coveredSeq = seq` (it is already `useSeq` from `:754`). Update the doc comment at `:103-106` (one rule: the launch position for every check; `resultSeq` is completion). Nothing else is needed for the plain case.
2. Same-command edits (`analyze.ts:981` `orderedSeq`, `:321-323`): today they are `seq-0.5 / seq / seq+0.5` around the command's result seq, which equals the check's old `coveredSeq`. With launch coverage a `before-check` edit (`sed -i x && pnpm test`, test `analyze.test.ts:383`) would become uncovered. Re-base on the check's launch: when `use.check !== null`, `base = use.check.useSeq`; `before-check = base-0.5`, `unknown = base`, `after-check = base+0.5`. (`unknown` equal to `coveredSeq` keeps reason "edit in the same command as the last check", test `:446-447`.) gitOp edits keep `seq` (`:981`). The pending use already carries `check` (`:778-780` `pending.set`).
3. Ordering between checks must stay "newest result" where the code says so. Today `lastCompleted` (`:471-474`), `hiddenFailure` (`:431-446`) and `supersedes` (`:521-532`) order by `coveredSeq` then `resultSeq`. After the change `coveredSeq` is launch order for all checks, which is already the bg rule (test `:631` "the check launched last decides"). Recommended default: keep it (one rule, launch order); see Q-A.
4. No schema/Story change (`schema: no`), no new fields, no new dependency (`deps: no`). `EditRec.seq` doc (`:81-84`) stays "result arrived" (the moment the edit landed).

## 3. Edge cases

- **Background (Q4, 2026-10-27):** unchanged; already launch-based. Launch result (`ev.background`, `:848`) skips the foreground branch. Late notification only sets `resultSeq`. `bgQuiet` (`:481`) and the `c.useSeq > lastEdit` incomplete test (`:476-478`) use `useSeq`; unaffected.
- **Parallel tool_use in one message:** blocks get consecutive seqs in block order; results are separate events. Rule: edit covered iff its result seq < check launch seq. Block order (edit, check) with results (edit, check): edit result seq 3 > check launch 2: now uncovered although the edit block came first. Conservative and ambiguous by nature (tools run concurrently); see Q-B (use the edit's launch seq instead would cover it).
- **Subagent checks:** same clock after ts merge (`subagents.ts:10`). Edit by parent between subagent check launch and result is uncovered. Q2 (2026-10-28, late subagent events stay with the calling prompt) unaffected: nothing moves between prompts. Test `analyze.test.ts:1310` (Q2 by timestamp) still passes: sub fail launches at ts 40 > main pass launch 30.
- **Check launched before an edit, result after another check:** `A(use 1,res 10) ... edit 3 ... B(use 5,res 6)`. A is uncovered, B covers: `checked` by B. If A failed, its failure is no longer shown (A does not cover the edit, same as the bg case). A and B both launched after the edit: ordering by launch; A (launch 1... ) see Q-A for a late failing A hiding behind an earlier-launched pass.
- **Re-run checks:** edit, check1 launch, edit2, check2 launch+result, check1 result: check2 covers all; check1 never covers edit2. Fine.
- **Failure with edit during:** a failing check launched before an edit, result after, becomes `unchecked: 1 edit after last check` instead of `failing` (consistent with bg). `setFailing`/Fix timing (`:837-852`) untouched.
- **Interrupted foreground (no result):** unchanged, `useSeq > lastEdit` incomplete path (`:476`).

## 4. Tests and fixtures

No fixture in `packages/core/fixtures/sessions/*.jsonl` has a foreground check open while an edit result arrives, nor a message with two tool_use blocks (scripted scan over all fixtures: 0 hits), so no `.labels.json` should change. `bg-check-edit-during.labels.json` already expects `unchecked` + `unchecked-edit:src/add.js`.

`analyze.test.ts` helpers `bash()`/`edit()` emit adjacent use+result, so foreground tests are insensitive except:
- `:446-447` "make fmt && pnpm test": reason `edit in the same command as the last check`. Safe only if step 2 keeps `unknown = base` (== `coveredSeq`). Name as the one potential expectation conflict; must stay unedited.
- `:383` `sed -i ... && pnpm test` is `checked`: needs `before-check = base-0.5`.
- `:128-137` "results are paired by id", `:1013-1034` BN-1/BN-2, `:637`, `:631`, `:1310` Q2, `:1234` Q4: expected unchanged.
- `shell-edits.test.ts:159-161` (order classification) unaffected: classifier, not seq.
- Golden `__golden__/` and `hints.test.ts`: expected unchanged (hints read `lastCheckSeq`); verify by running.
New tests (add only): launch, edit, result is not `checked` (fg, with `toolUse b1; ...edit; toolResult b1`); parallel (check, edit) blocks with edit result first and last; same-command before/after unchanged; subagent variant (guest check straddling a parent edit by ts); a new synthetic fixture `fg-check-edit-during` with labels (new file, not an edit of existing ones).

## 5. Phases and open questions

One phase (S, High + audit, `schema: no`, `deps: no`, files: `analyze.ts`, `analyze.test.ts`, one new fixture pair, maybe `scope.ts` comment). Gate: `node scripts/gate.mjs --base main --plan <plan.md> --run-check`; real-log PRE/POST audit as aggregates only (0 changes expected except rows with parallel Edit+check; each change must be an `unchecked` that was a false `checked`). Reviewer must not be the author model (ORCHESTRATION).

Open questions, recommended defaults:
- **Q-A** `lastCompleted`/`hiddenFailure` order by launch (all checks) or by result (foreground)? Default: launch for all, consistent with test `:631` and bg rule; revisit only if audit shows a late-finishing failing check being hidden by an earlier-launched pass in real logs. Note the owner's Q1 (2026-10-27: failing subagent check after green main stays failing, order by time) stays true for the test at `:1310`.
- **Q-B** Parallel (edit, check) in one message: edit result vs check launch (default, conservative: uncovered) or edit launch seq (covered)? Default conservative; the audit decides if too noisy.
- **Q-C** Failing check overtaken by an edit now shows `unchecked` not `failing`: accept (matches bg). Default accept.
- **Q-D** `coveredSeq` rename (e.g. `coverSeq`) skipped: touches `scope.ts`, `hints.ts` API for no behaviour change. Default: keep name, fix comment.
