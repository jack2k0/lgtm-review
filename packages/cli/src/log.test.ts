import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, test, vi } from "vitest";
import { logInternalError, requestRoute } from "./log.js";

const exec = promisify(execFile);

const SECRET = "sk-live-0123456789abcdefFAKE";
const SESSION_PATH = "/home/someone/.claude/projects/-home-someone-repo/0af9c2d1-7e3b.jsonl";
const TOKEN = "6f1a0d9c2b7e4f83a1d0c5b69e7f2a4d3c8b1e0f9a6d5c4b3e2f1a0d9c8b7e6f";
const ROUTE = "/api/sessions/:id/prompts/:n/diff";

describe("logInternalError", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("writes one line with the route template and the class, never the message", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = Object.assign(new Error(`cannot read ${SESSION_PATH} with ${TOKEN}: key ${SECRET}`), { code: "ENOENT" });
    logInternalError(ROUTE, error);
    expect(errors.mock.calls).toEqual([[`lgtm-review: internal error on ${ROUTE}: Error ENOENT`]]);
    const stderr = JSON.stringify(errors.mock.calls);
    for (const secret of [SECRET, SESSION_PATH, TOKEN, "cannot read", "/api/sessions/0af9c2d1"]) expect(stderr).not.toContain(secret);
  });

  test("prints the class and code only when both are plain identifiers", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    logInternalError(ROUTE, new TypeError("x"));
    logInternalError(ROUTE, Object.assign(new Error("x"), { name: "AbortError", code: "ERR_HTTP_HEADERS_SENT" }));
    logInternalError(ROUTE, Object.assign(new Error("x"), { name: `Error ${SECRET}`, code: "ENOENT" }));
    logInternalError(ROUTE, Object.assign(new Error("x"), { name: "x1", code: "ENOENT" }));
    logInternalError(ROUTE, Object.assign(new Error("x"), { code: `ENOENT ${SESSION_PATH}` }));
    logInternalError(ROUTE, Object.assign(new Error("x"), { code: "e2big" }));
    logInternalError(ROUTE, Object.assign(new Error("x"), { code: "" }));
    logInternalError(ROUTE, Object.assign(new Error("x"), { code: 42 }));
    expect(errors.mock.calls.map(([line]) => line)).toEqual([
      `lgtm-review: internal error on ${ROUTE}: TypeError`,
      `lgtm-review: internal error on ${ROUTE}: AbortError ERR_HTTP_HEADERS_SENT`,
      `lgtm-review: internal error on ${ROUTE}: Error ENOENT`,
      `lgtm-review: internal error on ${ROUTE}: Error ENOENT`,
      `lgtm-review: internal error on ${ROUTE}: Error`,
      `lgtm-review: internal error on ${ROUTE}: Error`,
      `lgtm-review: internal error on ${ROUTE}: Error`,
      `lgtm-review: internal error on ${ROUTE}: Error`,
    ]);
    const stderr = JSON.stringify(errors.mock.calls);
    for (const secret of [SECRET, SESSION_PATH, "e2big"]) expect(stderr).not.toContain(secret);
  });

  test("recognizes standard error codes containing digits", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    logInternalError(ROUTE, Object.assign(new Error(), { code: "E2BIG" }));
    expect(errors).toHaveBeenCalledWith(`lgtm-review: internal error on ${ROUTE}: Error E2BIG`);
  });

  test("stops before inspecting a proxy in the prototype chain", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const trap = vi.fn(() => undefined);
    const proxy = new Proxy({}, { getOwnPropertyDescriptor: trap });
    logInternalError(ROUTE, Object.create(proxy));
    expect(trap).not.toHaveBeenCalled();
  });

  test("does not run an accessor, touch a proxy, or read a primitive", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const hostile = vi.fn(() => {
      throw new Error(SECRET);
    });
    logInternalError(ROUTE, Object.defineProperty(new Error("x"), "code", { get: hostile }));
    logInternalError(ROUTE, new Proxy(Object.assign(new Error("x"), { code: "ENOENT" }), {}));
    logInternalError(ROUTE, `thrown ${SECRET}`);
    logInternalError(ROUTE, undefined);
    logInternalError(ROUTE, Object.create(null));
    expect(hostile).not.toHaveBeenCalled();
    expect(errors.mock.calls.map(([line]) => line)).toEqual(Array(5).fill(`lgtm-review: internal error on ${ROUTE}: Error`));
  });
});

describe("requestRoute", () => {
  test.each([
    ["/api/sessions", "/api/*"],
    ["/api/sessions/abc/prompts/0/diff?path=src/a.ts", "/api/*"],
    ["/api", "/api/*"],
    ["/apis", "static"],
    ["/assets/app.js?v=1#k=token", "static"],
    ["/index.html", "static"],
    [undefined, "static"],
  ])("%s is labelled %s", (rawUrl, label) => {
    expect(requestRoute(rawUrl)).toBe(label);
  });
});

function diagnosticProbe(nodeDebug: string) {
  // Node initializes debuglog at startup; changing process.env in a running worker is insufficient.
  const cli = join(dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs");
  return exec(process.execPath, [cli, "run", "src/log.test.ts", "-t", "^internal error diagnostic probe"], {
    cwd: join(dirname(fileURLToPath(import.meta.url)), ".."),
    env: { ...process.env, NODE_DEBUG: nodeDebug, NO_COLOR: "1", FORCE_COLOR: "0", LGTM_LOG_PROBE: "1" },
  });
}

test.each([
  { mode: "disabled", nodeDebug: "" },
  { mode: "enabled", nodeDebug: "lgtm-server" },
])("internal error diagnostic probe with NODE_DEBUG $mode", async ({ nodeDebug }) => {
  if (process.env.LGTM_LOG_PROBE !== undefined) {
    // The child run: the runner hides console output of a passing test, so the line is handed to the real stderr
    // as the terminal would receive it.
    vi.spyOn(console, "error").mockImplementation((line: string) => {
      process.stderr.write(`${line}\n`);
    });
    const error = Object.assign(new Error(`cannot read ${SESSION_PATH} with ${TOKEN}: key \x1b[31m${SECRET}\x1b[0m`), {
      code: "ENOENT",
    });
    const broken = Object.defineProperty(new Error(), "stack", { get() { throw new Error("stack failed"); } });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => logInternalError("static", broken)).not.toThrow();
    } finally {
      quiet.mockImplementation((line: string) => { process.stderr.write(line + "\n"); });
    }
    logInternalError("/api/sessions/:id", error);
    return;
  }

  const { stdout, stderr } = await diagnosticProbe(nodeDebug);
  expect(stdout).toMatch(/2 passed/);
  // Both probe cases run in the child, so each line is there twice.
  const line = "lgtm-review: internal error on /api/sessions/:id: Error ENOENT";
  const lines = stderr.split("\n").filter((l) => l.startsWith("lgtm-review: internal error"));
  expect(lines).toEqual([line, line]);
  const debugStarts = stderr.split("\n").filter((l) => l.startsWith("LGTM-SERVER "));
  if (nodeDebug === "") {
    expect(debugStarts).toEqual([]);
    for (const secret of [SECRET, SESSION_PATH, TOKEN]) expect(`${stdout}\n${stderr}`).not.toContain(secret);
  } else {
    // The stack carries the message: that is what the opt-in diagnostic is for. Escape sequences are removed whole.
    expect(debugStarts).toHaveLength(2);
    for (const start of debugStarts) {
      expect(start).toMatch(/^LGTM-SERVER \d+: Error: /);
      expect(start.endsWith(`cannot read ${SESSION_PATH} with ${TOKEN}: key ${SECRET}`)).toBe(true);
    }
    expect(stderr).toContain("    at ");
    for (const leftover of ["\x1b", "31m", "[0m"]) expect(stderr).not.toContain(leftover);
  }
}, 20_000);
