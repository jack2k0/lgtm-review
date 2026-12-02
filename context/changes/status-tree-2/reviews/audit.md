# Real-log audit, S-43 status-tree-2 (2026-12-02)

Orchestrator, host only, aggregates only. PRE = CLI at `main`, POST = CLI at the branch head (after phase 4), run back to back; scratchpad scripts count per-prompt PRE→POST pairs of status and of three reason notes (T = "(outside the session tree)", L = "earlier full run failed", S = "scoped to").

- 16 projects, 698 prompts. Status transitions: none (545 no-changes, 103 unchecked, 47 checked, 3 failing unchanged).
- Reason notes on `checked` prompts: 5 gained T; 2 gained L together with S; 2 gained S (outside path arguments or a `cd` prefix on a whole command); 3 kept S; 35 unchanged.
- An early run after phase 3 also showed 0 status changes.

Re-run after review round 1 (c53e04e, repoRoot from the session's own cwd, symlinked parents, `~` paths): identical pairs, 0 status changes.
