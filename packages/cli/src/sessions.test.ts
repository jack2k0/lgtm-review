import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, test, vi } from "vitest";
import { analyzeFile, analyzeFileDetail, loadRepoScripts, subagentStamp, type SessionFile } from "@lgtm/core/node";
import { createApi } from "./api.js";
import { runExport } from "./export.js";
import { analyzeSessions, readSessionDetail } from "./sessions.js";

vi.mock("@lgtm/core/node", { spy: true });

const fixtures = fileURLToPath(new URL("../../core/fixtures/sessions/", import.meta.url));
const summary = vi.mocked(analyzeFile);
const detail = vi.mocked(analyzeFileDetail);
const repo = vi.mocked(loadRepoScripts);
const stamp = vi.mocked(subagentStamp);
const exec = promisify(execFile);

const messageCanary = "MESSAGE-CANARY /synthetic/private-message sk-test-message123";
const codeCanary = "CODE-CANARY /synthetic/private-code sk-test-code456";
const folderCanary = "lgtm-session-path-canary-";
const brokenId = "synthetic-broken-session-id";
let tmp: string | undefined;

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  if (tmp !== undefined) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

function fixture() {
  tmp = mkdtempSync(join(tmpdir(), folderCanary));
  const dir = join(tmp, "main");
  const worktree = join(tmp, "worktree");
  const projectsDir = join(tmp, "projects");
  const mainLogs = join(projectsDir, "main");
  const wtLogs = join(projectsDir, "worktree");
  const archive = join(tmp, "archive");
  for (const path of [dir, worktree, mainLogs, wtLogs, archive]) mkdirSync(path, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"scripts":{"test":"main-check"}}');
  writeFileSync(join(worktree, "package.json"), '{"scripts":{"lint":"worktree-check"}}');
  const owner = join(mainLogs, "fork-resume-a.jsonl");
  const fork = join(archive, "fork-resume-b.jsonl");
  const broken = join(wtLogs, `${brokenId}.jsonl`);
  copyFileSync(join(fixtures, "fork-resume-a.jsonl"), owner);
  copyFileSync(join(fixtures, "fork-resume-b.jsonl"), fork);
  copyFileSync(owner, broken);
  [owner, fork, broken].forEach((path, i) => utimesSync(path, 1_700_000_000 + i, 1_700_000_000 + i));

  return {
    dir, worktree, projectsDir, owner, fork, broken,
    roots: [
      { dir, worktree: ".", projectDir: mainLogs, archiveDir: null },
      { dir: worktree, worktree: "wt", projectDir: wtLogs, archiveDir: archive },
    ],
    out: join(tmp, "result.html"),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function expectedOptions(id: string, script: string) {
  return { sessionId: id, file: `${id}.jsonl`, repo: { packageScripts: [script], makeTargets: [], scriptFiles: [] } };
}

test("CLI summaries preserve reader inputs, order, metadata and the error callback", async () => {
  const { dir, worktree, fork, owner, broken } = fixture();
  const files: SessionFile[] = [
    { path: fork, id: "fork", mtimeMs: 1, root: worktree, archived: true, worktree: "wt" },
    { path: broken, id: "broken", mtimeMs: 2, root: worktree },
    { path: owner, id: "owner", mtimeMs: 3 },
  ];
  const started = deferred<void>();
  const release = deferred<void>();
  const original = await vi.importActual<typeof import("@lgtm/core/node")>("@lgtm/core/node");
  const failure = new Error("synthetic read failure");
  summary.mockImplementationOnce(async (...args) => {
    started.resolve();
    await release.promise;
    return original.analyzeFile(...args);
  }).mockRejectedValueOnce(failure);
  const onError = vi.fn();

  const pending = analyzeSessions(files, dir, onError);
  await started.promise;
  try {
    expect(summary.mock.calls).toEqual([[fork, expectedOptions("fork", "lint")]]);
    expect(repo.mock.calls).toEqual([[worktree]]);
  } finally {
    release.resolve();
  }
  const result = await pending;

  expect(summary.mock.calls).toEqual([
    [fork, expectedOptions("fork", "lint")],
    [broken, expectedOptions("broken", "lint")],
    [owner, expectedOptions("owner", "test")],
  ]);
  expect(repo.mock.calls).toEqual([[worktree], [dir]]);
  expect(result.map((a) => a.sessionId)).toEqual(["fork", "owner"]);
  expect(result[0]).toMatchObject({ archived: true, worktree: "wt" });
  expect(result[1]).not.toHaveProperty("archived");
  expect(result[1]).not.toHaveProperty("worktree");
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError.mock.calls[0]?.[0]).toBe(files[1]);
  expect(onError.mock.calls[0]?.[1]).toBe(failure);

  await analyzeSessions(files, dir);
  expect(repo.mock.calls).toEqual([[worktree], [dir], [worktree], [dir]]);
});

test("CLI reports a shared repository load failure to onError for every affected file", async () => {
  const { dir, worktree, fork, owner, broken } = fixture();
  const files: SessionFile[] = [
    { path: fork, id: "fork", mtimeMs: 1, root: worktree },
    { path: broken, id: "broken", mtimeMs: 2, root: worktree },
    { path: owner, id: "owner", mtimeMs: 3 },
  ];
  const failure = new Error("synthetic repository read failure");
  const errors = vi.fn();
  repo.mockRejectedValueOnce(failure);

  const result = await analyzeSessions(files, dir, errors);

  expect(result.map((a) => a.sessionId)).toEqual(["owner"]);
  expect(repo.mock.calls).toEqual([[worktree], [dir]]);
  expect(summary.mock.calls).toEqual([[owner, expectedOptions("owner", "test")]]);
  expect(errors.mock.calls.map(([file]) => file)).toEqual(files.slice(0, 2));
  for (const [, error] of errors.mock.calls) expect(error).toBe(failure);

  expect((await analyzeSessions(files, dir)).map((a) => a.sessionId)).toEqual(["fork", "broken", "owner"]);
  expect(repo.mock.calls).toEqual([[worktree], [dir], [worktree], [dir]]);
});

test("detail reader keeps the analyzer and annotates only supplied metadata", async () => {
  const { dir, worktree, fork, owner } = fixture();
  const wtScripts = await loadRepoScripts(worktree);
  const mainScripts = await loadRepoScripts(dir);
  const tagged = await readSessionDetail({ path: fork, id: "fork", mtimeMs: 1, archived: true, worktree: "" }, wtScripts);
  const plain = await readSessionDetail({ path: owner, id: "owner", mtimeMs: 1 }, mainScripts);

  expect(detail.mock.calls).toEqual([
    [fork, expectedOptions("fork", "lint")],
    [owner, expectedOptions("owner", "test")],
  ]);
  expect(tagged).toBe(await detail.mock.results[0]?.value);
  expect(tagged.analysis).toMatchObject({ archived: true, worktree: "" });
  expect(tagged.analyzer.details()).toHaveLength(5);
  expect(plain).toBe(await detail.mock.results[1]?.value);
  expect(plain.analysis).not.toHaveProperty("archived");
  expect(plain.analysis).not.toHaveProperty("worktree");
});

async function apiGet(api: ReturnType<typeof createApi>, path: string) {
  const req = new IncomingMessage(new Socket());
  req.method = "GET";
  req.url = path;
  const res = new ServerResponse(req);
  const end = vi.spyOn(res, "end").mockReturnValue(res);
  if (!(await api(req, res, path))) return { status: 404 };
  const data = end.mock.calls[0]?.[0];
  return { status: res.statusCode, json: data === undefined ? undefined : JSON.parse(String(data)) };
}

async function shareInFlight<T>(
  request: () => Promise<T>,
  started: Promise<void>,
  lastPath: string,
  fail: () => void,
): Promise<[T, T]> {
  const first = request();
  await started;
  const polled = deferred<void>();
  stamp.mockImplementation(async (path) => {
    if (path === lastPath) polled.resolve();
    return "";
  });
  const second = request();
  await polled.promise;
  // After the last stamp, the request only has microtasks until it awaits the shared analysis.
  await setImmediate();
  fail();
  return Promise.all([first, second]);
}

describe("session diagnostic probe", () => {
  test("API shares rejected summary/detail loads and retries", async () => {
    const { dir, roots, projectsDir, owner, broken, fork } = fixture();
    const api = createApi({ dir, roots, projectsDir, webRoot: dir });
    const list = () => apiGet(api, "/api/sessions");
    const prompt = () => apiGet(api, "/api/sessions/fork-resume-b/prompts/0");

    const summaryStarted = deferred<void>();
    const summaryResult = deferred<never>();
    summary.mockImplementationOnce(() => {
      summaryStarted.resolve();
      return summaryResult.promise;
    });
    const lists = await shareInFlight(list, summaryStarted.promise, owner, () => {
      summaryResult.reject(Object.assign(new Error(messageCanary), { code: "ENOENT" }));
    });
    const sessions = [
      expect.objectContaining({ id: "fork-resume-a", worktree: "." }),
      expect.objectContaining({ id: "fork-resume-b", archived: true, worktree: "wt", forkOf: "fork-resume-a" }),
    ];
    expect(lists).toEqual(Array(2).fill({ status: 200, json: { dir, sessions } }));
    expect(summary.mock.calls.filter(([path]) => path === broken)).toHaveLength(1);
    expect((await list()).json.sessions).toContainEqual(expect.objectContaining({ id: brokenId }));
    expect(summary.mock.calls.filter(([path]) => path === broken)).toHaveLength(2);

    const detailStarted = deferred<void>();
    const detailResult = deferred<never>();
    detail.mockImplementationOnce(() => {
      detailStarted.resolve();
      return detailResult.promise;
    });
    const prompts = await shareInFlight(prompt, detailStarted.promise, owner, () => {
      detailResult.reject(Object.assign(new Error(messageCanary), { code: codeCanary }));
    });
    expect(prompts).toEqual([{ status: 404 }, { status: 404 }]);
    expect(detail.mock.calls).toEqual([[fork, expectedOptions("fork-resume-b", "lint")]]);

    const hostileCode = vi.fn(() => { throw new Error(codeCanary); });
    detail.mockRejectedValueOnce(Object.defineProperty(new Error(messageCanary), "code", { get: hostileCode }));
    expect(await prompt()).toEqual({ status: 404 });
    expect(hostileCode).not.toHaveBeenCalled();
    detail.mockRejectedValueOnce(Object.assign(new Error(messageCanary), { code: { value: codeCanary } }));
    expect(await prompt()).toEqual({ status: 404 });
    expect((await prompt()).status).toBe(200);
    expect(detail).toHaveBeenCalledTimes(4);
  });

  test("export retains inheritance and selected-file errors when a sibling cannot be read", async () => {
    const { dir, worktree, roots, projectsDir, owner, fork, broken, out } = fixture();
    const command = { dir, roots, projectsDir, out, prefix: "fork-resume-b", force: false, titles: false, diffs: true };
    summary.mockRejectedValueOnce(Object.assign(new Error(messageCanary), { code: "EACCES" }));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await runExport(command)).toBe(0);
    expect(errors).not.toHaveBeenCalled();
    expect(repo.mock.calls).toEqual([[worktree], [dir]]);
    expect(detail.mock.calls).toEqual([[fork, expectedOptions("fork-resume-b", "lint")]]);
    expect(summary.mock.calls).toEqual([
      [broken, expectedOptions(brokenId, "lint")],
      [owner, expectedOptions("fork-resume-a", "test")],
    ]);
    const html = readFileSync(out, "utf8");
    expect(html).toContain("3 prompts inherited from fork-res omitted.");
    expect(html).toContain('class="diff"');

    detail.mockRejectedValueOnce(new Error("synthetic selected-file failure"));
    expect(await runExport({ ...command, force: true })).toBe(1);
    expect(errors.mock.calls).toEqual([["lgtm-review: cannot read fork-resume-b.jsonl: synthetic selected-file failure"]]);
    expect(readFileSync(out, "utf8")).toBe(html);
  });
});

test("shared repository diagnostic probe", async () => {
  const { dir, worktree, roots, projectsDir, owner, broken, out } = fixture();
  const shared = join(dirname(owner), "synthetic-shared-repo.jsonl");
  const independent = join(dirname(broken), "synthetic-independent-read.jsonl");
  for (const path of [shared, independent]) {
    copyFileSync(owner, path);
    utimesSync(path, 1_700_000_003, 1_700_000_003);
  }
  const command = { dir, roots, projectsDir, out, prefix: "fork-resume-b", force: false, titles: false, diffs: true };
  const error = Object.assign(new Error(messageCanary), { code: "EIO" });
  repo.mockResolvedValueOnce(expectedOptions("fork-resume-b", "lint").repo).mockRejectedValueOnce(error);
  summary.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});

  expect(await runExport(command)).toBe(0);
  expect(errors).not.toHaveBeenCalled();
  expect(repo.mock.calls).toEqual([[worktree], [dir]]);
  expect(summary.mock.calls.map(([path]) => path)).toEqual([independent, broken]);
  expect(readFileSync(out, "utf8")).toContain('class="diff"');

  expect(await runExport({ ...command, force: true })).toBe(0);
  expect(repo.mock.calls).toEqual([[worktree], [dir], [worktree], [dir]]);
  expect(summary.mock.calls.map(([path]) => path)).toEqual([independent, broken, independent, shared, broken, owner]);
  expect(readFileSync(out, "utf8")).toContain("3 prompts inherited from fork-res omitted.");
});

function diagnosticProbe(pattern: string, nodeDebug: string) {
  // Node initializes debuglog at startup; changing process.env in a running worker is insufficient.
  const cli = join(dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs");
  return exec(process.execPath, [cli, "run", "src/sessions.test.ts", "-t", pattern], {
    env: { ...process.env, NODE_DEBUG: nodeDebug, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
}

test.each([
  { mode: "disabled", nodeDebug: "", expected: [] },
  {
    mode: "enabled",
    nodeDebug: "lgtm-session",
    expected: ["api-summary ENOENT", "api-detail UNKNOWN", "api-detail UNKNOWN", "api-detail UNKNOWN", "export-sibling-summary EACCES"],
  },
])("per-file diagnostic with NODE_DEBUG $mode", async ({ nodeDebug, expected }) => {
  const { stdout, stderr } = await diagnosticProbe("^session diagnostic probe", nodeDebug);

  expect(stdout).toMatch(/2 passed/);
  const debugLines = stderr.split("\n").filter((line) => line.startsWith("LGTM-SESSION "));
  expect(debugLines).toHaveLength(expected.length);
  expect(debugLines.map((line) => line.replace(/^LGTM-SESSION \d+: /, "")).sort()).toEqual([...expected].sort());
  for (const secret of [messageCanary, codeCanary, "MESSAGE-CANARY", "CODE-CANARY", "/synthetic/private-message", "/synthetic/private-code", "sk-test-message123", "sk-test-code456", folderCanary, brokenId, "fork-resume-b.jsonl"]) {
    expect(stderr).not.toContain(secret);
  }
});

test.each([
  { mode: "disabled", nodeDebug: "", expected: [] },
  { mode: "enabled", nodeDebug: "lgtm-session", expected: Array(3).fill("export-sibling-summary EIO") },
])("shared repository diagnostic with NODE_DEBUG $mode", async ({ nodeDebug, expected }) => {
  const { stdout, stderr } = await diagnosticProbe("^shared repository diagnostic probe$", nodeDebug);

  expect(stdout).toMatch(/1 passed/);
  const debugLines = stderr.split("\n").filter((line) => line.startsWith("LGTM-SESSION "));
  expect(debugLines.map((line) => line.replace(/^LGTM-SESSION \d+: /, ""))).toEqual(expected);
  for (const secret of [messageCanary, "MESSAGE-CANARY", "/synthetic/private-message", "sk-test-message123", folderCanary]) {
    expect(stderr).not.toContain(secret);
  }
});
