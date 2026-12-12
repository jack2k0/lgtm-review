# S-49 rollout audit

The inactive CI runner accepted all 50 first-parent comparisons in the locally recorded push range. This exact range needs no cutoff or exception.

- Local origin/main is 45c825b587fc18d6ebd841832b0203c3d35b09b1 and local main is 33993f36cf473358c44e0880a456010426438247. The range contains 129 commits overall.
- The audited runner is S-49 checkpoint 69c056b15ca2a07a215df8bd7ca5a3ed37329a84. I inspected each committed delta, then ran that exact current runner with a local synthetic push event for the same object IDs. It exited 0.
- The audit read local Git objects and committed plan blobs. It did not fetch, switch revisions, execute historical project code, run historical checks, or inspect session logs. The committed comparisons excluded untracked files.

| First-parent deltas | Count | Verified outcome |
|---|---:|---|
| Direct documentation and context commits | 41 | Gate exit 0 with no plan required, including nine archive commits. |
| Reviewed merges without advisories | 8 | Gate exit 0 after resolving each committed plan. |
| Reviewed merge with an advisory | 1 | The gate returned 2 on bdef8e9 and the push runner accepted its recorded review. |
| Blockers | 0 | All required plans resolved, and all checks or advisory receipts passed. |

All nine merge comparisons resolved a plan under context/changes/ from that merge revision. The later archive commits passed as context-only deltas. The archive-plan fallback did not run in this historical range and has separate synthetic coverage.

The receipt for bdef8e9 names base 6cf5013ea9 and reviewed head d6216a231e. Its recorded project check and review passed, and the merge tree equals the reviewed branch tree. The new comparison reproduced all three reported import-line changes at redact.perf.test.ts:2 and redact.test.ts:3,5. The existing single-advisory explanation follows the Gate block and satisfies the runner.

## Rollout boundary

On 2026-12-11, the owner delegated the CI policy choice. The selected policy uses strict PR status and accepts a push advisory only with exact reviewed merge evidence and an owner-approved explanation. The activation uses the standard reviewed merge, which supplies the plan through its subject.

The local `origin/main` and `main` now both resolve to 33993f36cf473358c44e0880a456010426438247. Record the full clean merge Gate output and explain each actual advisory. Replay from the remote boundary to the exact intended final tip before the owner's push. On 2026-12-11, the runner at 677789d replayed the same 50 first-parent comparisons through 33993f3 with the stricter golden policy and exited 0. It accepted the recorded advisory on bdef8e9. The final replay and GitHub push and PR statuses remain pending.
