# Review findings: k1-prepare

reviewers: agy

Round 1 on `c5cd2a6`, round 2 on `68bc24c` (verdict: approve). Implementation: Grok 4.6, fixes: Claude Sonnet and Opus.

| Severity | Finding | Verdict | Evidence |
|---|---|---|---|
| Important | `--out` through `link/..` could write into a checkout or the projects directory | fixed | `989e309`, rechecked in round 2 |
| Important | Unreadable subagent directories and broken symlinks were skipped silently | fixed | `989e309`, rechecked in round 2 |
| Important | Unexpected exceptions printed a traceback with paths | fixed | `989e309`, rechecked in round 2 |
| Important | Invalid UTF-8 was replaced instead of refused | fixed | `989e309`, rechecked in round 2 |
| Important | Unicode line separators in `--tuned` could drop an id | fixed | `989e309`, rechecked in round 2 |
| Important | Another letter case in `--out` bypassed the projects check on macOS (found by the fix author) | fixed | `68bc24c`, rechecked in round 2 |
| Nit | Blank or BOM-only names passed | fixed | `989e309` |
| Nit | Two tests verified less than the plan | fixed | `989e309` |
| Nit | A trailing slash in `--out` wrote through a dangling symlink | fixed | test "an --out path that ends with a slash is refused" |
