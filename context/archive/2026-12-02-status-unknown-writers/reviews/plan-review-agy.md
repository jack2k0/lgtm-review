**Verdict: APPROVE WITH CHANGES**

1. **[High] `push_files` does not match the stated rule.** Desired End State claims `push_files` counts, but `push` is in neither `STRONG` nor `WEAK`, and GitHub's `push_files` nests `{path, content}` inside `files`, missing Rule 4's top-level keys.
   *Fix:* Add `push` (and consider `modify`/`set`) to `WEAK` or drop `push_files` from Desired End State, and add it to Phase 1 tests.

2. **[High] Underspecified built-in skip list risks label/fixture regressions.** Research §2 Rule 1 ends with `"Bash..."`; existing fixtures use `TodoWrite` (matches `STRONG` `write`). Omitting non-edit built-ins (`TodoWrite`, `TaskCreate`, `TaskUpdate`, or `Edit`/`Write` lacking `filePath`) risks breaking existing expectations.
   *Fix:* Enumerate an explicit `BUILTIN_TOOLS` skip set, gate `isUnknownWriter` outside `EDIT_TOOLS`/`Bash` in `analyze.ts`, and add `TodoWrite`/`Agent`/`SendMessage`/`Edit` to Phase 1 negative tests.

3. **[High] `packages/web/src/viewmodel.ts` omitted from Phase 2 and gate.** Research §1/§6 state `incompleteMarkers` (`viewmodel.ts:129-135`) needs a regex update for `(mcp edits may be incomplete)`, yet Phase 2 and the `gate` allowlist omit it.
   *Fix:* Add `viewmodel(.test)?.ts` to Phase 2 and `gate`, or explicitly defer it in "What We're NOT Doing".

4. **[Medium] False positives in Name and Read-veto rules.** Unconstrained `STRONG` words flag non-file tools (`edit_issue`, `move_issue`, `append_comment` — inconsistent with excluding `create_issue`/`add_comment`), and the read-veto exception ("no STRONG word follows") flags `get_patch`, `list_patches`, and `get_edit_history`.
   *Fix:* Let only the shape rule override read-veto (or narrow overrides), handle `>2` `__` segments and camelCase acronyms (`createJSONFile`), and document accepted `STRONG` false positives.

5. **[Medium] Wrong `analyze.ts` hook point and ambiguous `checked` reason.** Plan cites `:1065` (inside the `Bash` `groups` loop) instead of the non-`Bash` path (`:1077`), and leaves unclear whether `checked` prompts with an earlier MCP write still append `(mcp edits may be incomplete)`.
   *Fix:* Target the non-`Bash` branch (`files: []`, `doc: false`, `scratch: false`, `unknown: true`, calling `noteEdit`) and specify `checked`-prompt suffix behavior.

6. **[Medium] Missing tests.**
   *Fix:* Add tests for: (a) S-54 launch/result concurrency (check launched before MCP write finishes → `unchecked`); (b) docs edit + MCP write → `unchecked`, not `docs-only`; (c) subagent MCP write both after and before a main-thread check (verifying `writeShape` survives subagent parsing); (d) shape rule overriding read-veto.
