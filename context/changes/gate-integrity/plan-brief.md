# S-49 gate integrity — Phase 1 brief

The local gate runs the actual project check and reports fresh execution. Turbo includes shared TypeScript and script inputs in its task hashes. The subprocess regression uses a disposable executable and preserves the existing success, failure, and output assertions.

The phase changes `turbo.json`, `scripts/gate.mjs`, and `packages/cli/src/gate.test.ts`. Run the targeted regression, compare task hashes after temporary input changes, and capture the full check and gate output. Hold for review.

The [cumulative plan](plan.md) tracks golden approvals, assertion detection, tiers, lint boundaries, and CI policy in subsequent phases.
