# Real-log audit, S-53 status-chain-2 (2026-12-02)

Run by the orchestrator on the host (aggregates only; no prompt text, commands or paths). `node scripts/audit/compare.mjs --cli <cli.js>` with the CLI built at `main` (73735eb) for PRE and at the branch head (ff9fcb5) for POST.

- Result: PRE == POST, byte-identical output (`diff` empty).
- Corpus: 16 projects, 698 tool rows (7 excluded as modified in the last 30 min), A 628 rows, B 689 rows, C 61 rows.
- B status, truth variant main: 627/689 = 91.0% both runs; reason class 538/689 = 78.1% both runs.
- Status changes: 0. No real-log command uses any of the new forms (`A || T`, `false && T`, `! T`, discarded output behind a later `||`/`;`, `| head`/`| true`/`| :`, a filter pipe after an earlier check, flake8 diagnostics under `--exit-zero`) in a way that changes a status. The rules are covered by unit tests only.

## Re-run after review round 1 (c850547)

PRE (`main`) and POST run back to back on the same corpus (the first run's 30-minute exclusion window had moved: 2 rows excluded instead of 7). PRE == POST, byte-identical. 16 projects, 698 tool rows; B 694 rows, status (truth main) 632/694 = 91.1%, reason class 543/694 = 78.2%. Status changes: 0.
