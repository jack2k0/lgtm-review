# Exclude the root pnpm store from review

One phase on `change/ignore-pnpm-store` in `../lgtm-review-ignore-pnpm-store`. Use the [shared verification and review steps](../../../docs/prompts/05-beta-codex.md). Record the actual base SHA. Planning snapshot is 012d1d6.

Medium · gpt-6-luna low. The original workspace reported 8,402 store paths among 8,407 changes. A clean worktree can reproduce the rule without a store.

1. Before editing, run `git check-ignore -v --no-index .pnpm-store/v10/files/example`. Expect no repository match. Record any global ignore separately.
2. Add only `/.pnpm-store/` to the root .gitignore. Never delete, stage or inspect cache contents.
3. Repeat the probe and require the root rule. Check that `packages/core/.pnpm-store/example` and `docs/example.md` do not match the new rule. Verify `git ls-files --others --exclude-standard -- .pnpm-store/` returns no paths. Preserve unrelated untracked files. Do not change gate logic.

```gate
allow: ^\.gitignore$
allow: ^context/changes/ignore-pnpm-store/
deps: no
schema: no
```
