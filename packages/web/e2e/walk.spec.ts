import { test, expect, type Locator, type Page } from "@playwright/test";
import type { AxeResults } from "axe-core";
import { projectDirFor } from "@lgtm/core/node";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

async function checkNarrow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
}

async function checkFocus(target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  await expect(target).toBeFocused();
  const outlined = await target.evaluate((node) => {
    const css = getComputedStyle(node);
    return node.matches(":focus-visible") && css.outlineStyle !== "none" && css.outlineWidth !== "0px";
  });
  expect(outlined).toBe(true);
}

async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let i = 0; i < 80; i++) {
    if (await target.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Keyboard could not reach a required control");
}

async function activate(page: Page, target: Locator): Promise<void> {
  await tabTo(page, target);
  await checkFocus(target);
  await page.keyboard.press("Enter");
}

async function audit(page: Page, screen: string): Promise<void> {
  await checkNarrow(page);
  if (!(await page.evaluate(() => "axe" in window))) await page.evaluate(axeSource);
  const serious = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(): Promise<AxeResults> } }).axe;
    const { violations } = await axe.run();
    return violations.filter(({ impact }) => impact === "serious" || impact === "critical")
      .map(({ id, impact, nodes }) => ({ id, impact, nodes: nodes.length }));
  });
  await test.info().attach(`axe-${screen}`, { body: JSON.stringify(serious), contentType: "application/json" });
  expect(serious, screen).toEqual([]);
}

const cliPath = fileURLToPath(new URL("../../../packages/cli/dist/cli.js", import.meta.url));

test.describe("E2E browser walkthrough", () => {
  let tmp: string;
  let repoDir: string;
  let projectsDir: string;
  let child: ChildProcess;
  let serverUrl: string;
  let sessionFile: string;

  test.beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), "lgtm-e2e-"));
    const checkout = join(tmp, `checkout-${"unbroken".repeat(21)}`);
    mkdirSync(checkout, { recursive: true });
    repoDir = realpathSync(checkout);

    // Initialize a git repo so git operations and branch resolution succeed
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "E2E Test"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "e2e@example.com"], { cwd: repoDir });

    const srcDir = join(repoDir, "src");
    mkdirSync(srcDir, { recursive: true });
    const addFile = join(srcDir, "add.js");
    writeFileSync(addFile, "export const add = (a, b) => a - b;\n");
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

    writeFileSync(join(srcDir, "extra.js"), "export const extra = true;\n");

    // Synthetic Claude Code session directory
    projectsDir = join(tmp, "projects");
    const projectDir = projectDirFor(repoDir, projectsDir);
    mkdirSync(projectDir, { recursive: true });

    const sessionId = "00000000-0000-4000-8000-000000000001";
    const xssPayload = "<img src=x onerror=alert(1)>";
    const sessionRecords = [
      {
        type: "user",
        uuid: "00000000-0000-4000-8000-000000000001",
        parentUuid: null,
        sessionId,
        timestamp: "2026-01-01T00:00:01.000Z",
        cwd: repoDir,
        gitBranch: "main",
        version: "2.1.0",
        message: { role: "user", content: `Fix the add function ${xssPayload}` },
      },
      {
        type: "assistant",
        uuid: "00000000-0000-4000-8000-000000000002",
        parentUuid: "00000000-0000-4000-8000-000000000001",
        sessionId,
        timestamp: "2026-01-01T00:00:02.000Z",
        cwd: repoDir,
        gitBranch: "main",
        version: "2.1.0",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: `Reading ${addFile}.` },
            { type: "tool_use", id: "toolu_01", name: "Read", input: { file_path: addFile } },
          ],
        },
      },
      {
        type: "user",
        uuid: "00000000-0000-4000-8000-000000000003",
        parentUuid: "00000000-0000-4000-8000-000000000002",
        sessionId,
        timestamp: "2026-01-01T00:00:03.000Z",
        cwd: repoDir,
        gitBranch: "main",
        version: "2.1.0",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "toolu_01", content: "export const add = (a, b) => a - b;\n" }],
        },
      },
      {
        type: "assistant",
        uuid: "00000000-0000-4000-8000-000000000004",
        parentUuid: "00000000-0000-4000-8000-000000000003",
        sessionId,
        timestamp: "2026-01-01T00:00:04.000Z",
        cwd: repoDir,
        gitBranch: "main",
        version: "2.1.0",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: `Editing ${addFile}.` },
            {
              type: "tool_use",
              id: "toolu_02",
              name: "Edit",
              input: { file_path: addFile, old_string: "a - b", new_string: "a + b" },
            },
          ],
        },
      },
      {
        type: "user",
        uuid: "00000000-0000-4000-8000-000000000005",
        parentUuid: "00000000-0000-4000-8000-000000000004",
        sessionId,
        timestamp: "2026-01-01T00:00:05.000Z",
        cwd: repoDir,
        gitBranch: "main",
        version: "2.1.0",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "toolu_02", content: "File updated." }],
        },
        toolUseResult: {
          type: "update",
          filePath: addFile,
          oldString: "a - b",
          newString: "a + b",
          structuredPatch: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: ["-export const add = (a, b) => a - b;", "+export const add = (a, b) => a + b;"],
            },
          ],
        },
      },
      {
        type: "assistant",
        uuid: "00000000-0000-4000-8000-000000000006",
        parentUuid: "00000000-0000-4000-8000-000000000005",
        sessionId,
        timestamp: "2026-01-01T00:00:06.000Z",
        cwd: repoDir,
        gitBranch: "main",
        version: "2.1.0",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Running tests." },
            { type: "tool_use", id: "toolu_03", name: "Bash", input: { command: "pnpm test" } },
          ],
        },
      },
      {
        type: "user",
        uuid: "00000000-0000-4000-8000-000000000007",
        parentUuid: "00000000-0000-4000-8000-000000000006",
        sessionId,
        timestamp: "2026-01-01T00:00:07.000Z",
        cwd: repoDir,
        gitBranch: "main",
        version: "2.1.0",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "toolu_03", content: "Tests: 1 passed" }],
        },
      },
      {
        type: "assistant",
        uuid: "00000000-0000-4000-8000-000000000008",
        parentUuid: "00000000-0000-4000-8000-000000000007",
        sessionId,
        timestamp: "2026-01-01T00:00:08.000Z",
        cwd: repoDir,
        gitBranch: "main",
        version: "2.1.0",
        message: { role: "assistant", content: [{ type: "text", text: "Fixed; tests pass." }] },
      },
    ];

    sessionFile = join(projectDir, `${sessionId}.jsonl`);
    writeFileSync(
      sessionFile,
      sessionRecords.map((r) => JSON.stringify(r)).join("\n") + "\n",
    );

    // Start CLI
    child = spawn("node", [cliPath, "--no-open", "--dir", repoDir, "--projects-dir", projectsDir], {
      env: { ...process.env, CI: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    serverUrl = await new Promise<string>((resolve, reject) => {
      let out = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Timed out waiting for CLI URL. Output: ${out}`));
      }, 15000);

      child.stdout?.on("data", (chunk) => {
        out += chunk.toString();
        const m = /^(http:\/\/127\.0\.0\.1:\d+\/#k=[0-9a-f]{64})$/m.exec(out);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]!);
        }
      });

      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`CLI exited prematurely with code ${code}. Output: ${out}`));
      });
    });
  });

  test.afterAll(async () => {
    if (child && !child.killed) {
      child.kill("SIGINT");
      await new Promise<void>((resolve) => {
        child.on("exit", () => resolve());
        setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // Process might have already exited before SIGKILL.
          }
          resolve();
        }, 3000);
      });
    }
    if (tmp) {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("walks list, session, Steps, diff and Map with no console errors and no 390px scroll", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      consoleErrors.push(err.message);
    });

    const checkNoHorizontalScroll = async () => {
      await page.setViewportSize({ width: 390, height: 800 });
      // Give layout a tick to settle
      await page.waitForTimeout(50);
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollWidth).toBeLessThanOrEqual(390);
      await page.setViewportSize({ width: 1280, height: 800 });
    };

    // 1. List view
    await page.goto(serverUrl);
    const sessionLink = page.getByRole("link", { name: /Fix the add function|00000000/ });
    await expect(sessionLink).toBeVisible();
    await checkNoHorizontalScroll();

    // 2. Session view
    await sessionLink.click();
    await expect(page.getByRole("heading", { level: 2 })).toContainText("Fix the add function");
    await checkNoHorizontalScroll();

    // Verify log text containing <img src=x onerror=...> shows as text and does not render <img>
    expect(await page.locator("img[src='x']").count()).toBe(0);
    await expect(page.locator("body")).toContainText("<img src=x onerror=alert(1)>");

    // 3. Steps view
    const stepsLink = page.getByRole("link", { name: /Steps of prompt 1|Steps/ }).first();
    await stepsLink.click();
    await expect(page.locator(".step, .steps").first()).toBeVisible();
    await checkNoHorizontalScroll();

    // 4. Diff view
    // Either click file link from Steps or navigate via hash
    const fileLink = page.getByRole("button", { name: /add\.js/ }).or(page.getByRole("link", { name: /add\.js/ })).first();
    if (await fileLink.isVisible()) {
      await fileLink.click();
    } else {
      // Find diff link in prompt table or navigate directly
      const hash = await page.evaluate(() => window.location.hash);
      const baseHash = hash.replace(/\/steps.*$/, "");
      await page.evaluate((h) => { window.location.hash = `${h}/diff?path=src%2Fadd.js`; }, baseHash);
    }
    await expect(page.locator(".diff, .diff-body").first()).toBeVisible();
    await checkNoHorizontalScroll();

    // 5. Map view
    // Navigate back: Diff -> Steps -> Session -> Map
    const backToSteps = page.getByRole("link", { name: /Back to steps/ }).first();
    await backToSteps.click();
    const backToSession = page.getByRole("link", { name: /Back to session/ }).first();
    await backToSession.click();
    const mapLink = page.getByRole("link", { name: "Map" }).first();
    await expect(mapLink).toBeVisible();
    await mapLink.click();
    await expect(page.locator(".map-scroll").first()).toBeVisible();
    await checkNoHorizontalScroll();

    // No console or page errors throughout the walk
    expect(consoleErrors).toEqual([]);
  });

  const sessionLink = (page: Page) => page.getByRole("link", { name: /Fix the add function|00000000/ });
  const stepsLink = (page: Page) => page.getByRole("link", { name: "Steps of prompt 1" });

  test("audits all seven views at 390px and restores focus along the keyboard walkthrough", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(msg.text()); });
    page.on("pageerror", (error) => { consoleErrors.push(error.message); });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(serverUrl);
    await expect(sessionLink(page)).toBeVisible();
    await expect(page.getByText(`1 session for ${repoDir}`, { exact: false })).toBeVisible();
    await audit(page, "list");
    await tabTo(page, sessionLink(page));
    await page.keyboard.press("Shift+Tab");
    await expect(sessionLink(page)).not.toBeFocused();
    await page.keyboard.press("Tab");
    await checkFocus(sessionLink(page));
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 2 })).toContainText("Fix the add function");
    expect(await page.locator("img[src='x']").count()).toBe(0);
    await expect(page.locator("body")).toContainText("<img src=x onerror=alert(1)>");
    await audit(page, "session");

    await activate(page, stepsLink(page));
    await expect(page.locator(".step, .steps").first()).toBeVisible();
    await audit(page, "steps");
    const file = page.getByRole("button", { name: /add\.js/ }).first();
    await activate(page, file);
    await expect(page.locator(".diff, .diff-body").first()).toBeVisible();
    await audit(page, "diff");
    await page.keyboard.press("Escape");
    await checkFocus(page.getByRole("link", { name: /Back to session/ }));
    await expect(page.locator(".step, .steps").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await checkFocus(stepsLink(page));

    const promptMap = page.getByRole("link", { name: "Import map of prompt 1" });
    await activate(page, promptMap);
    await expect(page.locator(".map-scroll").first()).toBeVisible();
    await audit(page, "map");
    const play = page.getByRole("link", { name: /Play the change/ });
    await activate(page, play);
    await expect(page.getByRole("button", { name: "Done" })).toBeVisible();
    await audit(page, "play");
    await page.keyboard.press("Escape");
    await checkFocus(play);
    await page.keyboard.press("Escape");
    await checkFocus(promptMap);

    const gitLink = page.getByRole("link", { name: "Git cross-check" });
    await activate(page, gitLink);
    const gitTable = page.getByRole("table", { name: "Uncommitted files in src/" });
    await expect(gitTable).toBeVisible();
    await expect(gitTable.locator("thead th[scope=col]")).toHaveText(["Path", "Status"]);
    await expect(gitTable.getByRole("row", { name: /src\/extra\.js/ }).getByRole("cell")).toHaveText(["src/extra.js", "??"]);
    await audit(page, "git");
    const gitScroll = page.getByRole("region", { name: "Uncommitted changes in src" });
    await tabTo(page, gitScroll);
    await checkFocus(gitScroll);
    await page.keyboard.press("Escape");
    await checkFocus(gitLink);
    await page.keyboard.press("Escape");
    await checkFocus(sessionLink(page));

    const credential = new URL(serverUrl).hash.slice(3);
    const exposed = await page.evaluate((token) => document.body.textContent?.includes(token)
      || [...document.links].some((link) => link.href.includes(token)) || location.hash.includes(token), credential);
    expect(exposed).toBe(false);
    expect(consoleErrors).toEqual([]);
  });

  test("the empty list shows the full repository path without document-level scroll", async ({ page }) => {
    const hidden = `${sessionFile}.inactive`;
    renameSync(sessionFile, hidden);
    try {
      await page.setViewportSize({ width: 390, height: 800 });
      await page.goto(serverUrl);
      await expect(page.getByText(`No sessions found for ${repoDir}`, { exact: true })).toBeVisible();
      await checkNarrow(page);
    } finally {
      renameSync(hidden, sessionFile);
    }
  });

  test("a delayed Escape return respects focus the user moved after landing", async ({ page }) => {
    await page.goto(serverUrl);
    await activate(page, sessionLink(page));
    await expect(stepsLink(page)).toBeVisible();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/sessions", async (route) => {
      await held;
      await route.continue();
    });
    try {
      await page.keyboard.press("Escape");
      await checkFocus(page.getByRole("heading", { name: "Sessions" }));
      await page.keyboard.press("Shift+Tab");
      const pause = page.getByRole("button", { name: "Pause live updates" });
      await checkFocus(pause);
      release();
      await expect(sessionLink(page)).toBeVisible();
      await checkFocus(pause);
    } finally {
      release();
    }
  });

  test("an invalid API response keeps return focus on the standard request alert heading", async ({ page }) => {
    await page.goto(serverUrl);
    await activate(page, sessionLink(page));
    await expect(stepsLink(page)).toBeVisible();
    await page.route("**/api/sessions", (route) => route.fulfill({ contentType: "application/json", body: "{invalid" }));
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alert")).toHaveText("Unexpected response from the server");
    await checkFocus(page.getByRole("heading", { name: "Sessions" }));
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  });

  test("a render error hides raw values and permits native Enter to retry the same route", async ({ page }) => {
    const canary = "SYNTHETIC_RENDER_ERROR_CANARY";
    const consoleErrors: string[] = [];
    const consoleArgs: Promise<unknown[]>[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      consoleErrors.push(msg.text());
      consoleArgs.push(Promise.all(msg.args().map((arg) => arg.jsonValue())));
    });
    page.on("pageerror", (error) => { pageErrors.push(error.message); });
    await page.route("**/assets/*.js", async (route) => {
      const response = await route.fetch();
      const js = await response.text();
      // Make the actual Steps descendant throw during render, without a product-side hook.
      const marker = 'className:"prompt-title"';
      const injected = `className:(globalThis.lgtmTestThrow ? (()=>{throw new Error(${JSON.stringify(canary)})})() : "prompt-title")`;
      await route.fulfill({ response, body: js.replace(marker, injected) });
    });
    await page.addInitScript(() => { Object.assign(window, { lgtmTestThrow: true }); });
    await page.goto(serverUrl);
    await activate(page, sessionLink(page));
    await activate(page, stepsLink(page));
    const failed = page.getByRole("alert").filter({ hasText: "This view could not be displayed." });
    const retry = page.getByRole("button", { name: "Retry" });
    await expect(failed).toBeVisible();
    const failedRoute = new URL(page.url()).hash;
    await activate(page, retry);
    await expect(failed).toBeVisible();
    expect(new URL(page.url()).hash).toBe(failedRoute);
    await page.evaluate(() => { Object.assign(window, { lgtmTestThrow: false }); });
    await activate(page, retry);
    await expect(page.locator(".step, .steps").first()).toBeVisible();
    await expect(failed).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe(failedRoute);
    await expect(page.locator("body")).not.toContainText(canary);
    expect(consoleErrors.join(" ")).not.toContain(canary);
    expect(JSON.stringify(await Promise.all(consoleArgs))).not.toContain(canary);
    expect(pageErrors).toEqual([]);
  });

  test("keeps the focused Steps back link when the diff return finishes loading", async ({ page }) => {
    await page.goto(serverUrl);
    await activate(page, sessionLink(page));
    await activate(page, stepsLink(page));
    await activate(page, page.getByRole("button", { name: /add\.js/ }).first());
    await expect(page.locator(".diff, .diff-body").first()).toBeVisible();

    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route(/\/api\/sessions\/[^/]+\/prompts\/\d+$/, async (route) => {
      await held;
      await route.continue();
    });

    try {
      await page.keyboard.press("Escape");
      await expect(page.locator("main [data-route-loading]")).toBeVisible();
      const back = page.getByRole("link", { name: /Back to session/ });
      await expect(back).toHaveCount(1);
      await checkFocus(back);
      const initialFocus = await back.evaluateHandle((node) => {
        const state = { node, blurred: false };
        node.addEventListener("blur", () => { state.blurred = true; }, { once: true });
        return state;
      });

      release();
      await expect(page.locator(".step, .steps").first()).toBeVisible();
      await expect(back).toHaveCount(1);
      await checkFocus(back);
      const retained = await back.evaluate((node, initial) => ({
        sameNode: node === initial.node,
        blurred: initial.blurred,
      }), initialFocus);
      expect(retained).toEqual({ sameNode: true, blurred: false });
    } finally {
      release();
    }
  });
});
