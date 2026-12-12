#!/usr/bin/env bash
# Run from the repository root after installing Chromium.
set -eu
web="$(pwd)/packages/web"
probe="$(mktemp -d)"
trap 'rm -rf "$probe"' EXIT
ln -s "$web/node_modules" "$probe/node_modules"
cat > "$probe/playwright.config.ts" <<CONFIG
import config from "$web/playwright.config";
export default { ...config, testDir: ".", outputDir: "./results" };
CONFIG
cat > "$probe/synthetic.spec.ts" <<'SPEC'
import { test, expect } from "@playwright/test";
test("synthetic trace probe", async ({ page }, info) => {
  expect(info.project.retries).toBe(0);
  await page.setContent("<button>synthetic</button>");
  expect(await page.title()).toBe("deliberate synthetic failure");
});
SPEC
if FORCE_COLOR=0 "$web/node_modules/.bin/playwright" test -c "$probe/playwright.config.ts" > "$probe/log" 2>&1; then
  exit 1
fi
if ! grep -Fq 'Expected: "deliberate synthetic failure"' "$probe/log"; then
  cat "$probe/log"
  exit 1
fi
grep -Fq '1 failed' "$probe/log"
shopt -s nullglob
traces=("$probe"/results/*/trace.zip)
if [[ ${#traces[@]} != 1 ]]; then
  echo "Expected one failure trace, found ${#traces[@]}"
  exit 1
fi
unzip -tq "${traces[0]}"
unzip -p "${traces[0]}" test.trace | grep -Fq 'deliberate synthetic failure'
echo "Verified one readable trace from the synthetic zero-retry failure."
