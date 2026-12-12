# S-49 gate integrity — Phase 3 activation brief

Activate the reviewed CI gate runner for pull requests and pushes to `main`. PRs require gate exit 0. A push advisory needs the reviewed merge’s exact advisory text and details and the owner’s recorded explanation. Document the committed plan lookup, High-tier paths, and golden approvals in `REVIEW.md`.

Edit `.github/workflows/ci.yml`, `scripts/gate-ci.mjs`, `scripts/gate.test.mjs`, `REVIEW.md`, and this change’s context. Give each main push its own workflow concurrency group. Require a validated committed plan for every delta outside Low-tier documentation and context, including ordinary merges. The release pins are already present at a reviewed checkpoint.

Run the synthetic gate tests, parse both workflow YAML files, and capture the project check and phase gate. The [rollout audit](reviews/rollout.md) tracks replay of the exact reviewed merge and verification of GitHub statuses after publication.
