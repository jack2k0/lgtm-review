# Review findings: ci-audit-job

reviewers: opus, agy

Round 1 on `12066e8`, two parallel reviewers. Both found the workflows correct and the new test too loose. The orchestrator replaced the pattern checks with a comparison of the whole `audit.yml` and confirmed three mutations by running the test: a job-level name, a masked exit code after the audit, and job-level permissions.

| Severity | Finding | Verdict | Evidence |
|---|---|---|---|
| Important | A `uses:` below `name:` escaped the pin check (agy) | fixed | whole-file comparison, `1e89462` |
| Important | A job-level `name:` below another key escaped the test (agy, opus) | fixed | mutation fails the test, `1e89462` |
| Important | Job-level `permissions:` in `audit.yml` escaped the test (agy, opus) | fixed | mutation fails the test, `1e89462` |
| Nit | Trigger and command patterns were not anchored (agy, opus) | fixed | a masked exit code fails the test, `1e89462` |
| Nit | Deleting `pnpm check` from the job escaped the test (opus) | fixed | the step is now matched in place |
| Pre-existing | The fuzz test in `redact.test.ts` can exceed 5 s on a loaded machine (opus) | deferred | not caused by this change; Node 26 is not slower |
