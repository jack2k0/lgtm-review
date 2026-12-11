# First-use pilot facilitator script

This is a proposed, local-only pilot for 5–10 consenting first-time users. Use synthetic data only. Do not collect session logs, names, recordings, or individual answers; keep aggregate results below. Do not contact participants until the owner arranges the pilot. Review and verification follow [REVIEW.md](../REVIEW.md); the project context is in the [roadmap](../context/foundation/roadmap.md).

## Facilitator preparation (before timing)

Use macOS or Linux, Node >= 22, pnpm 11.2.2, a browser, and a disposable checkout at local pre-integration candidate SHA `012d1d69ead27939b1a67a2c870b51f75719503d`. The candidate is unpublished; provide the verified local `lgtm-review-0.1.0.tgz`, SHA-256 `d390d8490c3462fe068494b9ded216027a740ab7bf7270840281ce465d36a360`. Check it with `shasum -a 256 "$TARBALL"` (or `sha256sum "$TARBALL"` on Linux). Stop if it differs. Prewarm the pnpm store with the package dependencies before the session: `--offline` below requires them to be cached. Install the candidate checkout's locked dependencies and run `pnpm build` once to prepare the synthetic generator; this preparation is outside the participant timer.

Generate a fresh synthetic example from that checkout. On the observed macOS setup the default temporary path used a `/var` alias that made discovery fail; use the canonical `/private/tmp` as shown (on Linux use a canonical temporary directory instead). The generator makes a temporary synthetic git repository and session and writes a static export in the checkout. It prints the temporary directory; copy that entire path into `DEMO` below. Keep the synthetic directory for the session and delete it afterwards.

```sh
cd /path/to/disposable-candidate-checkout
PILOT_TMP=/private/tmp  # On Linux, use a canonical temporary directory such as /tmp.
pnpm install --frozen-lockfile
pnpm build
TMPDIR="$PILOT_TMP" KEEP_DEMO_TMP=1 node scripts/build-demo.mjs
```

Prepare a new empty consumer directory for each participant and give them these commands with `TARBALL` and `DEMO` replaced by the absolute paths on the test machine. Use separate synthetic projects and archive paths; never point the pilot at a real Claude directory. Confirm the archive and consumer directories are outside the synthetic repository. The shell commands assume paths may contain spaces.

```sh
TARBALL='/absolute/path/to/lgtm-review-0.1.0.tgz'
DEMO='/absolute/path/printed/by/generator'
PILOT=$(mktemp -d "$PILOT_TMP/lgtm-pilot.XXXXXX")
cd "$PILOT"
printf '{"private":true}\n' > package.json
mkdir empty
```

## Script and scoring

1. Say: “Install the local package and find a useful example session. You may follow the commands provided. Tell me when you can see its prompts.” Start the install timer immediately before the first command below. Let the participant run the commands, including the empty-project check. It should print `No Claude Code sessions found for ...`; then use the next command to route to the synthetic example. Open the printed local URL if the browser does not open automatically, select the session, and stop the timer when its prompt table is visible. The server stays running; stop it with Ctrl+C after the task. Treat the token-bearing URL as private.

   ```sh
   pnpm add --offline "$TARBALL"
   ./node_modules/.bin/lgtm-review --dir "$DEMO/shop" --projects-dir "$PILOT/empty" --archive-dir "$PILOT/archive" --list
   ./node_modules/.bin/lgtm-review --dir "$DEMO/shop" --projects-dir "$DEMO/projects" --archive-dir "$PILOT/archive"
   ```

   Success means the useful session is visible within **less than 60 seconds**, without help. Start at the install command, not the preparatory variable assignments; include the no-session check and navigation. Record the install-to-session time. If installation fails, the participant needs help, gives up, or misses the deadline, count a miss. If they cannot reach an example unaided, record that category as well.

2. Once the prompt table is visible, say: “Which changed file has an unchecked edit, and what evidence tells you it is unchecked?” Start a fresh timer when the question is revealed and stop when they give both file and reason. Success is the correct file and reason in **less than 30 seconds** without help. Wrong or incomplete answers, help, abandonment and deadline misses count as misses. Do not reveal the answer section below during the task.

3. Separately, optionally measure a **warm launch** after installation: stop the server, start a new timer immediately before re-running the last command, and stop when the session prompt table is visible. Report it separately; it never replaces install-to-session. If a static HTML export is used instead, call it a **static viewing task** and report it separately; opening HTML is not a successful CLI launch. The generator writes `docs/demo/index.html` for this alternative.

Allow completion after a deadline if useful, but keep the score as a miss. For each task record attempted, unassisted successes within the deadline, median time among those successes, and failure category counts (help, wrong/incomplete answer, abandonment, timeout, install/launch failure, cannot reach example). Categories can overlap; state that counts are not additive. If none succeed, write “not applicable” for the median. Aggregate immediately; do not retain participant-level notes. The facilitator should avoid coaching during timed tasks; if help is needed, stop the timer and count a miss.

Proposed decision rule: if **two or more** participants cannot reach an example unassisted, prioritise a separate offline demo plan. This is a proposed pilot decision, not an implemented product requirement.

## Facilitator-only answer

Prompt 3, “Add an order list view that uses the Order model,” changes `backend/orders/views.py`: the diff adds `from .models import Order`. The prompt is **Unchecked** with reason **no checks ran**; its `unchecked-edit` hint says no check completed in this prompt. Expanded UI abbreviates the displayed file to `orders/views.py`; the CLI `--list` output supplies the full path. The earlier two prompts' passing tests do not check this later edit.

## Preliminary local verification

On 2026-12-11, macOS arm64, Node v26.13.0 and pnpm 11.2.2, using the candidate SHA and digest above, a fresh synthetic demo and clean temporary consumer produced the expected empty-session message and the synthetic session. An automated Chromium dry run using `--no-open --port 0` and a warm offline pnpm store took 0.29 s for installation and 0.96 s from install to the visible prompt table, including the empty check. The expanded prompt showed `orders/views.py`, `Unchecked`, `no checks ran`, and `unchecked-edit`; CLI list confirmed the full path. These are preliminary automated observations, not participant outcomes or a human task time. They depend on the machine, cached dependencies, and browser setup.

## Aggregate results (owner to complete)

Participant collection: pending. Attempted pilot participants: pending.

| Task | Attempted | Unassisted successes within deadline | Median successful time | Failure categories and counts |
|---|---:|---:|---:|---|
| Install to useful session (<60 s) | pending | pending | pending | pending |
| Identify file and reason (<30 s) | pending | pending | pending | pending |
| Warm launch (optional, separate) | pending | pending | pending | pending |
| Static viewing (optional, separate; not CLI launch) | pending | pending | pending | pending |

Cannot reach example unassisted: pending; proposed offline-demo decision: pending.
