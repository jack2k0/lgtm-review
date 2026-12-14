# Contributing

## Setup

- Node >= 22 and the pnpm version pinned in `package.json` (`packageManager`). Use pnpm, never npm or yarn.
- Install and run every check from a checkout:

```bash
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` runs lint, the type checks, the unit and performance tests, the build, the package smoke test, and verifies that the demo page is current.

## Fixtures and privacy

Tests use synthetic or fully anonymised fixtures only. Real Claude Code session logs (`~/.claude/projects`) contain secrets and personal data: never copy their content into a fixture, a commit, an issue or a review comment.

## Process

Changes follow the contributor rules in [AGENTS.md](AGENTS.md) and the review flow in [REVIEW.md](REVIEW.md): one change per worktree and branch, a plan with a `gate` block, and `node scripts/gate.mjs --base main --plan <plan.md>` before each commit.

## Problems and questions

Bugs and ideas go to [Issues](https://github.com/jack2k0/lgtm-review/issues). Security problems follow [SECURITY.md](SECURITY.md) instead.
