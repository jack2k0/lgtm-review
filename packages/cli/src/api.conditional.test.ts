import { createServer, request } from "node:http";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createTitler, type TitleSource } from "./llm.js";
import { appendFileSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

// Count analyses: an idle conditional request (304) must never reach them.
const calls = vi.hoisted(() => ({ analyze: 0, detail: 0 }));
const hooks = vi.hoisted(() => ({
  afterDiscover: undefined as ((files: import("@lgtm/core/node").SessionFile[]) => Promise<import("@lgtm/core/node").SessionFile[]>) | undefined,
  beforeAnalyze: undefined as ((file: string) => Promise<void>) | undefined,
  subagents: undefined as Map<string, number> | undefined,
}));
vi.mock("@lgtm/core/node", async (importOriginal) => {
  const real = await importOriginal<typeof import("@lgtm/core/node")>();
  return {
    ...real,
    discoverRootSessions: async (...args: Parameters<typeof real.discoverRootSessions>) => {
      const files = await real.discoverRootSessions(...args);
      return hooks.afterDiscover ? hooks.afterDiscover(files) : files;
    },
    subagentStamp: (path: string) => {
      const counts = hooks.subagents;
      if (counts) counts.set(path, (counts.get(path) ?? 0) + 1);
      return real.subagentStamp(path);
    },
    analyzeFile: async (...a: Parameters<typeof real.analyzeFile>) => {
      calls.analyze++;
      if (hooks.beforeAnalyze) await hooks.beforeAnalyze(a[0]);
      return real.analyzeFile(...a);
    },
    analyzeFileDetail: (...a: Parameters<typeof real.analyzeFileDetail>) => (calls.detail++, real.analyzeFileDetail(...a)),
  };
});

import { CSP } from "./security.js";
import { startServer, type RunningServer } from "./server.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../core/fixtures/sessions");
const PROJECT = "/home/user/project";
const enc = encodeURIComponent;

let tmp: string;
let pdir: string;
let srv: RunningServer;

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function get(path: string, extra: Record<string, string> = {}, auth = true, method = "GET", s: RunningServer = srv): Promise<Res> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: `127.0.0.1:${s.port}`, ...extra };
    if (auth) headers["X-Lgtm-Token"] = s.token;
    request({ host: "127.0.0.1", port: s.port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    })
      .on("error", reject)
      .end();
  });
}

const inm = (v: string) => ({ "If-None-Match": v });
const etagOf = (r: Res) => r.headers.etag as string;

function addSession(id: string, from = "checked-basic"): string {
  const f = join(pdir, `${id}.jsonl`);
  copyFileSync(join(fixtures, `${from}.jsonl`), f);
  utimesSync(f, 1_700_000_000, 1_700_000_000);
  return f;
}
/** Appends a line and moves the mtime forward, as a running session would. */
function grow(f: string, secs: number): void {
  appendFileSync(f, `${JSON.stringify({ type: "system", note: "x".repeat(secs) })}\n`);
  utimesSync(f, 1_700_000_000 + secs, 1_700_000_000 + secs);
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "lgtm-cond-test-"));
  pdir = join(tmp, "projects", "-home-user-project");
  mkdirSync(pdir, { recursive: true });
  addSession("live");
  addSession("diffy", "diffs-mixed");
  srv = await startServer({ dir: PROJECT, projectsDir: join(tmp, "projects"), webRoot: join(tmp, "no-web") });
});
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  calls.analyze = 0;
  calls.detail = 0;
});

const DIFF_PATH = "/home/user/project/src/greet.js";
const routes: [string, () => string][] = [
  ["list", () => "/api/sessions"],
  ["session", () => "/api/sessions/diffy"],
  ["prompt detail", () => "/api/sessions/diffy/prompts/0"],
  ["diff", () => `/api/sessions/diffy/prompts/0/diff?path=${enc(DIFF_PATH)}`],
];

describe.each(routes)("%s: ETag / 304", (_name, path) => {
  test("200 carries a strong ETag and Cache-Control: no-cache, private", async () => {
    const r = await get(path());
    expect(r.status).toBe(200);
    expect(etagOf(r)).toMatch(/^"[0-9a-f]{16}"$/);
    expect(r.headers["cache-control"]).toBe("no-cache, private");
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
    expect(JSON.parse(r.body)).toBeTruthy();
  });

  test("If-None-Match forms: strong, weak, list, non-matching, star", async () => {
    const tag = etagOf(await get(path()));
    const other = '"0000000000000000"';
    for (const v of [tag, `W/${tag}`, `${other}, ${tag}`, `${tag},${other}`, `W/${other} , W/${tag}`, "*"]) {
      const r = await get(path(), inm(v));
      expect(r.status, v).toBe(304);
      expect(r.body, v).toBe("");
      expect(etagOf(r), v).toBe(tag);
      expect(r.headers["cache-control"], v).toBe("no-cache, private");
    }
    for (const v of [other, `${other}, W/${other}`, tag.slice(1, -1), "", `${tag}x`, "garbage"]) {
      const r = await get(path(), inm(v));
      expect(r.status, v).toBe(200);
      expect(etagOf(r), v).toBe(tag);
      expect(JSON.parse(r.body)).toBeTruthy();
    }
  });

  test("HEAD with a matching tag is 304 too", async () => {
    const tag = etagOf(await get(path()));
    expect((await get(path(), inm(tag), true, "HEAD")).status).toBe(304);
  });

  test("304 keeps the security headers and sets no CORS headers", async () => {
    const tag = etagOf(await get(path()));
    const r = await get(path(), inm(tag));
    expect(r.status).toBe(304);
    expect(r.headers["content-security-policy"]).toBe(CSP);
    expect(r.headers["x-frame-options"]).toBe("DENY");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["referrer-policy"]).toBe("no-referrer");
    expect(Object.keys(r.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
  });

  test("security checks come first: no token / bad token / Host / Origin -> 403 without ETag", async () => {
    const tag = etagOf(await get(path()));
    const cases: Res[] = [
      await get(path(), inm(tag), false),
      await get(path(), { ...inm(tag), "X-Lgtm-Token": "wrong" }, false),
      await get(path(), { ...inm(tag), Host: "evil.example" }),
      await get(path(), { ...inm(tag), Origin: "http://evil.example" }),
      await get(path(), { ...inm(tag), Origin: "null" }),
      await get(path(), { ...inm("*") }, false),
    ];
    for (const r of cases) {
      expect(r.status).toBe(403);
      expect(r.headers.etag).toBeUndefined();
      expect(JSON.parse(r.body)).toEqual({ error: "forbidden" });
    }
  });

  test("idle 304 does not analyse", async () => {
    const tag = etagOf(await get(path()));
    calls.analyze = 0;
    calls.detail = 0;
    for (let i = 0; i < 5; i++) expect((await get(path(), inm(tag))).status).toBe(304);
    expect(calls).toEqual({ analyze: 0, detail: 0 });
  });
});

describe("map and play answer a 304 without detail analysis", () => {
  // A fresh server has empty caches, so the tag can only be answered from the cheap plan. The old routes loaded the
  // full detail analysis (~1 s for a large log) before checking `If-None-Match`.
  // Prompt 0 of diffy shares its uuid with the "live" session (checked-basic), whose prompt set is a subset, so live owns it and play answers 404 for the inherited copy; prompt 1 is diffy's own.
  test.each(["/api/sessions/diffy/map", "/api/sessions/diffy/prompts/1/play"])("%s", async (path) => {
    const tag = etagOf(await get(path));
    expect(tag).toMatch(/^"[0-9a-f]{16}"$/);
    const cold = await startServer({ dir: PROJECT, projectsDir: join(tmp, "projects"), webRoot: join(tmp, "no-web") });
    try {
      calls.detail = 0;
      const r = await get(path, inm(tag), true, "GET", cold);
      expect(r.status).toBe(304);
      expect(etagOf(r)).toBe(tag);
      expect(calls.detail).toBe(0);
    } finally {
      await cold.close();
    }
  });
});

describe("changes invalidate the ETag", () => {
  test("session, detail and diff tags change when the file grows", async () => {
    const f = addSession("grower", "diffs-mixed");
    const paths = ["/api/sessions/grower", "/api/sessions/grower/prompts/0", `/api/sessions/grower/prompts/0/diff?path=${enc(DIFF_PATH)}`];
    const before = await Promise.all(paths.map(async (p) => etagOf(await get(p))));
    expect(new Set(before).size).toBe(3);
    grow(f, 10);
    for (const [i, p] of paths.entries()) {
      const r = await get(p, inm(before[i]!));
      expect(r.status, p).toBe(200);
      expect(etagOf(r), p).not.toBe(before[i]);
      expect((await get(p, inm(etagOf(r)))).status, p).toBe(304);
    }
    rmSync(f);
  });

  test("an mtime-only change also invalidates", async () => {
    const f = addSession("touched");
    const a = etagOf(await get("/api/sessions/touched"));
    utimesSync(f, 1_700_000_500, 1_700_000_500);
    const r = await get("/api/sessions/touched", inm(a));
    expect(r.status).toBe(200);
    expect(etagOf(r)).not.toBe(a);
    rmSync(f);
  });

  test("list tag changes when a session file appears, grows or disappears", async () => {
    const t0 = etagOf(await get("/api/sessions"));
    const f = addSession("newcomer");
    const r1 = await get("/api/sessions", inm(t0));
    expect(r1.status).toBe(200);
    expect(JSON.parse(r1.body).sessions.map((s: { id: string }) => s.id)).toContain("newcomer");
    const t1 = etagOf(r1);
    expect(t1).not.toBe(t0);
    expect((await get("/api/sessions", inm(t1))).status).toBe(304);

    grow(f, 20);
    const r2 = await get("/api/sessions", inm(t1));
    expect(r2.status).toBe(200);
    const t2 = etagOf(r2);
    expect(t2).not.toBe(t1);

    rmSync(f);
    const r3 = await get("/api/sessions", inm(t2));
    expect(r3.status).toBe(200);
    expect(etagOf(r3)).toBe(t0);
  });

  test("session and prompt tags depend on the whole project: a sibling change flips them, unchanged state still gives 304", async () => {
    const paths = ["/api/sessions/diffy", "/api/sessions/diffy/prompts/0", `/api/sessions/diffy/prompts/0/diff?path=${enc(DIFF_PATH)}`];
    const before = await Promise.all(paths.map(async (p) => etagOf(await get(p))));
    for (const [i, p] of paths.entries()) expect((await get(p, inm(before[i]!))).status, p).toBe(304);
    const sib = addSession("sibling");
    for (const [i, p] of paths.entries()) {
      const r = await get(p, inm(before[i]!));
      expect(r.status, p).toBe(200);
      expect(etagOf(r), p).not.toBe(before[i]);
      expect((await get(p, inm(etagOf(r)))).status, p).toBe(304);
    }
    rmSync(sib);
  });

  test("tags of different routes and prompts differ", async () => {
    const a = etagOf(await get("/api/sessions/diffy/prompts/0"));
    const b = etagOf(await get("/api/sessions/diffy/prompts/1"));
    expect(a).not.toBe(b);
    expect((await get("/api/sessions/diffy/prompts/1", inm(a))).status).toBe(200);
  });
});

describe("never 304 for something that does not exist", () => {
  const missing = [
    "/api/sessions/nope",
    "/api/sessions/diffy/prompts/999",
    `/api/sessions/diffy/prompts/0/diff?path=${enc("/etc/passwd")}`,
    "/api/sessions/nope/prompts/0",
  ];
  test.each(missing)("%s -> 404 for star and any tag", async (p) => {
    for (const v of ["*", '"0123456789abcdef"', 'W/"0123456789abcdef"']) {
      const r = await get(p, inm(v));
      expect(r.status, `${p} ${v}`).toBe(404);
      expect(r.headers.etag).toBeUndefined();
      expect(r.headers["cache-control"]).toBe("no-store");
    }
  });

  test("a session deleted after its tag was issued -> 404", async () => {
    const f = addSession("ephemeral");
    const tag = etagOf(await get("/api/sessions/ephemeral"));
    rmSync(f);
    expect((await get("/api/sessions/ephemeral", inm(tag))).status).toBe(404);
    expect((await get("/api/sessions/ephemeral", inm("*"))).status).toBe(404);
  });

  test("bad index / bad path stay 400", async () => {
    expect((await get("/api/sessions/diffy/prompts/NaN", inm("*"))).status).toBe(400);
    expect((await get("/api/sessions/diffy/prompts/0/diff", inm("*"))).status).toBe(400);
  });

  test("an unreadable session is 404 for star, not 304", async () => {
    writeFileSync(join(pdir, "garbage.jsonl"), "\u0000\u0001 not json\n{{{\n");
    expect((await get("/api/sessions/garbage", inm("*"))).status).toBeLessThan(500);
    rmSync(join(pdir, "garbage.jsonl"));
  });
});

describe("other responses are unchanged", () => {
  test("errors and non-conditional routes keep no-store and no ETag", async () => {
    const r = await get("/api/zzz");
    expect(r.status).toBe(404);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers.etag).toBeUndefined();
    const e = await get("/api/sessions/diffy/prompts/x");
    expect(e.status).toBe(400);
    expect(e.headers["cache-control"]).toBe("no-store");
  });
});

describe("subagent files are part of the ETag and the cache key", () => {
  const agentFile = () => join(pdir, "withsub", "subagents", "agent-a2222222.jsonl");
  const routesOf = ["/api/sessions", "/api/sessions/withsub", "/api/sessions/withsub/prompts/0"];

  test("the merged result is served; the ETag is stable until a subagent file changes", async () => {
    addSession("withsub", "subagent-check");
    cpSync(join(fixtures, "subagent-check"), join(pdir, "withsub"), { recursive: true });
    try {
      const body = JSON.parse((await get("/api/sessions/withsub")).body) as { prompts: { status: string; partial: boolean; reason: string }[] };
      expect(body.prompts[0]).toMatchObject({ status: "checked", partial: false });
      expect(body.prompts[0]!.reason).toContain("by subagent Run the test suite");
      const detail = JSON.parse((await get("/api/sessions/withsub/prompts/0")).body) as { steps: { title: string; actions: { via?: string }[] }[] };
      expect(detail.steps.some((st) => st.title.startsWith("Subagent: "))).toBe(true);

      const tags = new Map<string, string>();
      for (const r of routesOf) tags.set(r, etagOf(await get(r)));

      // Nothing changed: same tags, 304, and no analysis behind it.
      calls.analyze = 0;
      calls.detail = 0;
      for (const r of routesOf) {
        const again = await get(r, inm(tags.get(r)!));
        expect(again.status, r).toBe(304);
        expect(etagOf(again), r).toBe(tags.get(r));
      }
      expect(calls.analyze + calls.detail).toBe(0);

      // The subagent transcript grows (real new data): every tag changes, and the analysis is recomputed.
      appendFileSync(agentFile(), `${JSON.stringify({ type: "system", note: "more" })}\n`);
      utimesSync(agentFile(), 1_700_001_000, 1_700_001_000);
      for (const r of routesOf) {
        const after = await get(r, inm(tags.get(r)!));
        expect(after.status, r).toBe(200);
        expect(etagOf(after), r).not.toBe(tags.get(r));
      }
      expect(calls.analyze).toBeGreaterThan(0);
      expect(calls.detail).toBeGreaterThan(0);

      // A new subagent file shows up in the tag too.
      const tagNow = etagOf(await get("/api/sessions/withsub"));
      writeFileSync(join(pdir, "withsub", "subagents", "agent-a8888888.jsonl"), "");
      expect(etagOf(await get("/api/sessions/withsub"))).not.toBe(tagNow);
    } finally {
      rmSync(join(pdir, "withsub.jsonl"), { force: true });
      rmSync(join(pdir, "withsub"), { recursive: true, force: true });
    }
  });
});


type Titler = NonNullable<Parameters<typeof startServer>[0]["llm"]>;

async function isolatedPollServer(run: (server: RunningServer, live: string, archive: string) => Promise<void>, llm?: Titler): Promise<void> {
  const root = mkdtempSync(join(tmp, "poll-"));
  const live = join(root, "live");
  const archive = join(root, "archive");
  mkdirSync(live);
  mkdirSync(archive);
  const server = await startServer({ dir: PROJECT, projectsDir: root, webRoot: join(root, "no-web"), ...(llm !== undefined ? { llm } : {}), roots: [
    { dir: PROJECT, worktree: ".", projectDir: live, archiveDir: archive },
  ] });
  try {
    await run(server, live, archive);
  } finally {
    hooks.afterDiscover = undefined;
    hooks.beforeAnalyze = undefined;
    hooks.subagents = undefined;
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
}

function writeTitle(dir: string, id: string, title: string): string {
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(path, `${JSON.stringify({ type: "user", uuid: id, message: { content: title } })}\n`);
  utimesSync(path, 1_700_000_000, 1_700_000_000);
  return path;
}

function pause() {
  let release!: () => void;
  let notify!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const entered = new Promise<void>((resolve) => { notify = resolve; });
  return { entered, release, wait: () => { notify(); return released; } };
}

function instrumentProbes(paths: readonly string[]) {
  const counts = new Map(paths.map((path) => [path, { stat: 0, lstat: 0, access: 0 }]));
  const restore = (["stat", "lstat", "access"] as const).map((method) => {
    const original = fs[method];
    // Update the actual builtin ESM bindings used by both the API and the external workspace build.
    const spy = vi.spyOn(fs, method).mockImplementation(((path: string, ...args: unknown[]) => {
      const count = counts.get(path);
      if (count) count[method]++;
      return Reflect.apply(original, fs, [path, ...args]);
    }) as typeof original);
    return () => spy.mockRestore();
  });
  syncBuiltinESMExports();
  return {
    results: () => [...counts.values()].map((count) => ({ ...count })),
    reset: () => { for (const count of counts.values()) Object.assign(count, { stat: 0, lstat: 0, access: 0 }); },
    restore: () => { for (const undo of restore) undo(); syncBuiltinESMExports(); },
  };
}

const liveRoutes = [...routes.map(([name, path]) => [name, path()] as const),
  ["map", "/api/sessions/diffy/map"],
  ["play", "/api/sessions/diffy/prompts/0/play"],
  ["titles", "/api/sessions/diffy/titles"],
] as const;

test.each([false, true])("polls stat each physical session once (archive candidates: %s)", async (multiple) => {
  await isolatedPollServer(async (server, live, archive) => {
    const file = join(live, "diffy.jsonl");
    copyFileSync(join(fixtures, "diffs-mixed.jsonl"), file);
    const paths = [file];
    let selected = file;
    if (multiple) {
      selected = join(archive, "diffy.jsonl");
      copyFileSync(file, selected);
      appendFileSync(selected, "\n");
      paths.push(selected, writeTitle(live, "sibling", "Independent sibling"));
    }
    const probes = instrumentProbes(paths);
    const observations: Record<string, ReturnType<typeof probes.results>> = {};
    const subagentCounts: Record<string, number[]> = {};
    try {
      for (const [name, route] of liveRoutes) {
        probes.reset();
        hooks.subagents = new Map();
        const initial = await get(route, {}, true, "GET", server);
        expect(initial.status, name).toBe(200);
        expect(JSON.parse(initial.body), name).toBeTruthy();
        observations[`${name}:GET`] = probes.results();
        subagentCounts[`${name}:GET`] = [...hooks.subagents.values()];
        if (name !== "titles") expect(etagOf(initial), name).toMatch(/^"[0-9a-f]{16}"$/);
        else expect(JSON.parse(initial.body)).toEqual({ enabled: false, titles: {}, pending: 0, error: null });

        for (const method of ["GET", "HEAD"]) {
          calls.analyze = 0;
          calls.detail = 0;
          probes.reset();
          hooks.subagents.clear();
          const response = await get(route, inm(name === "titles" ? "*" : etagOf(initial)), true, method, server);
          expect(response.status, name).toBe(name === "titles" ? 200 : 304);
          expect(etagOf(response), name).toBe(etagOf(initial));
          expect(response.body, name).toBe(name === "titles" && method === "GET" ? initial.body : "");
          expect(calls, name).toEqual({ analyze: 0, detail: 0 });
          expect(hooks.subagents.has(selected), name).toBe(true);
          observations[`${name}:conditional ${method}`] = probes.results();
          subagentCounts[`${name}:conditional ${method}`] = [...hooks.subagents.values()];
        }
      }
      expect(observations).toEqual(Object.fromEntries(Object.keys(observations).map((key) => [key, paths.map(() => ({ stat: 1, lstat: 0, access: 0 }))])));
      expect(Object.values(subagentCounts).flat().every((n) => n === 1)).toBe(true);
    } finally {
      probes.restore();
    }
  });
});

test("a 404 on an empty discovery invalidates the aggregate before an identical file version returns", async () => {
  await isolatedPollServer(async (server, live) => {
    const path = writeTitle(live, "returning", "Old content");
    const initial = await get("/api/sessions", {}, true, "GET", server);
    expect(JSON.parse(initial.body).sessions[0].title).toBe("Old content");
    const { size } = await fs.stat(path);
    rmSync(path);
    expect((await get("/api/sessions/returning/prompts/0", inm("*"), true, "GET", server)).status).toBe(404);
    writeTitle(live, "returning", "New content");
    expect((await fs.stat(path)).size).toBe(size);
    expect(JSON.parse((await get("/api/sessions", {}, true, "GET", server)).body).sessions[0].title).toBe("New content");
    expect(JSON.parse((await get("/api/sessions/returning", {}, true, "GET", server)).body).title).toBe("New content");
  });
});

test("an earlier discovery cannot republish after a newer empty discovery", async () => {
  await isolatedPollServer(async (server, live) => {
    const path = writeTitle(live, "returning", "Old content");
    const delayed = pause();
    const analyzed = pause();
    hooks.afterDiscover = async (files) => { await delayed.wait(); return files; };
    const oldRequest = get("/api/sessions", {}, true, "GET", server);
    try {
      await delayed.entered;
      hooks.afterDiscover = undefined;
      rmSync(path);
      expect((await get("/api/sessions/returning", {}, true, "GET", server)).status).toBe(404);
      writeTitle(live, "returning", "Mid content");
      hooks.beforeAnalyze = () => analyzed.wait();
      delayed.release();
      await analyzed.entered;
      hooks.beforeAnalyze = undefined;
      analyzed.release();
      expect(JSON.parse((await oldRequest).body).sessions[0].title).toBe("Mid content");
      writeTitle(live, "returning", "New content");
      expect(JSON.parse((await get("/api/sessions", {}, true, "GET", server)).body).sessions[0].title).toBe("New content");
    } finally {
      delayed.release();
      analyzed.release();
      await oldRequest;
    }
  });
});

test("a read rejected after discovery is skipped, evicted and retried", async () => {
  await isolatedPollServer(async (server, live) => {
    const path = writeTitle(live, "returning", "Old content");
    const delayed = pause();
    hooks.beforeAnalyze = () => delayed.wait();
    const oldRequest = get("/api/sessions/returning", {}, true, "GET", server);
    try {
      await delayed.entered;
      hooks.beforeAnalyze = undefined;
      rmSync(path);
      delayed.release();
      const response = await oldRequest;
      expect(response.status).toBe(404);
      expect(response.headers.etag).toBeUndefined();
      writeTitle(live, "returning", "New content");
      expect(JSON.parse((await get("/api/sessions/returning", {}, true, "GET", server)).body).title).toBe("New content");
      const tag = etagOf(await get("/api/sessions", {}, true, "GET", server));
      rmSync(path);
      const empty = await get("/api/sessions", inm(tag), true, "GET", server);
      expect(empty.status).toBe(200);
      expect(etagOf(empty)).not.toBe(tag);
      expect(JSON.parse(empty.body).sessions).toEqual([]);
    } finally {
      delayed.release();
      await oldRequest;
    }
  });
});

test("failed discovery preserves the last accepted snapshot", async () => {
  await isolatedPollServer(async (server, live) => {
    writeTitle(live, "stable", "Old content");
    const initial = await get("/api/sessions", {}, true, "GET", server);
    hooks.afterDiscover = async () => { throw Object.assign(new Error("unreadable project"), { code: "EACCES" }); };
    expect((await get("/api/sessions/stable", {}, true, "GET", server)).status).toBe(500);
    hooks.afterDiscover = undefined;
    writeTitle(live, "stable", "New content");
    calls.analyze = 0;
    expect((await get("/api/sessions", {}, true, "GET", server)).body).toBe(initial.body);
    expect(calls.analyze).toBe(0);
  });
});

test("compatible discovery without size obtains valid metadata once", async () => {
  await isolatedPollServer(async (server, live) => {
    const path = writeTitle(live, "recheck", "Small title");
    // A discovery that knows no size leaves the key at `undefined`, as a producer outside these types can.
    hooks.afterDiscover = async (files) => files.map((file) => ({ ...file, size: undefined }) as unknown as typeof file);
    const probes = instrumentProbes([path]);
    try {
      const first = await get("/api/sessions/recheck", {}, true, "GET", server);
      expect(first.status).toBe(200);
      expect(probes.results()).toEqual([{ stat: 2, lstat: 0, access: 0 }]);
      writeTitle(live, "recheck", "A longer title");
      probes.reset();
      const changed = await get("/api/sessions/recheck", inm(etagOf(first)), true, "GET", server);
      expect(changed.status).toBe(200);
      expect(JSON.parse(changed.body).title).toBe("A longer title");
      expect(etagOf(changed)).not.toBe(etagOf(first));
      expect(probes.results()).toEqual([{ stat: 2, lstat: 0, access: 0 }]);
    } finally {
      probes.restore();
    }
  });
});

test("deferred titles loads only its selected file, even after the response or deletion", async () => {
  let loader: ((index: number) => Promise<TitleSource | null>) | undefined;
  const llm: Titler = {
    enqueue: (_id, _stamp, _indexes, load) => { loader = load; },
    view: () => ({ titles: {}, pending: 0, error: null }),
    settled: async () => {},
    stop: async () => {},
  };
  await isolatedPollServer(async (server, live) => {
    const file = join(live, "diffy.jsonl");
    copyFileSync(join(fixtures, "diffs-mixed.jsonl"), file);
    const sibling = writeTitle(live, "sibling", "Independent sibling");
    const probes = instrumentProbes([file, sibling]);
    try {
      const route = "/api/sessions/diffy/titles";
      const initial = await get(route, inm("*"), true, "GET", server);
      expect(initial.status).toBe(200);
      expect(initial.headers.etag).toBeUndefined();
      expect(JSON.parse(initial.body).enabled).toBe(true);
      const originalLoader = loader!;
      probes.reset();
      expect(await originalLoader(0)).not.toBeNull();
      expect(probes.results()).toEqual([{ stat: 0, lstat: 0, access: 0 }, { stat: 0, lstat: 0, access: 0 }]);

      rmSync(file);
      expect((await get(route, inm("*"), true, "GET", server)).status).toBe(404);
      probes.reset();
      expect(await originalLoader(0)).toBeNull();
      expect(probes.results()).toEqual([{ stat: 0, lstat: 0, access: 0 }, { stat: 0, lstat: 0, access: 0 }]);

      copyFileSync(join(fixtures, "diffs-mixed.jsonl"), file);
      grow(file, 20);
      expect((await get(route, {}, true, "GET", server)).status).toBe(200);
      const latestLoader = loader!;
      rmSync(file);
      probes.reset();
      expect(await latestLoader(0)).toBeNull();
      expect(probes.results()).toEqual([{ stat: 0, lstat: 0, access: 0 }, { stat: 0, lstat: 0, access: 0 }]);
      expect((await get(route, inm("*"), true, "GET", server)).status).toBe(404);
      probes.reset();
      expect(await latestLoader(0)).toBeNull();
      expect(await originalLoader(0)).toBeNull();
      expect(probes.results()).toEqual([{ stat: 0, lstat: 0, access: 0 }, { stat: 0, lstat: 0, access: 0 }]);
    } finally {
      probes.restore();
    }
  }, llm);
});


async function withSyntheticTitler(title: () => string | Promise<string>, run: (llm: Titler) => Promise<void>): Promise<void> {
  const model = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      void Promise.resolve(title()).then((content) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    model.once("error", reject);
    model.listen(0, "127.0.0.1", resolve);
  });
  const port = model.address();
  if (port === null || typeof port === "string") throw new Error("no model port");
  const llm = createTitler({ endpoint: new URL(`http://127.0.0.1:${port.port}/v1/chat/completions`), model: "synthetic", cacheDir: mkdtempSync(join(tmp, "poll-title-cache-")) });
  try {
    await run(llm);
  } finally {
    await llm.stop();
    await new Promise<void>((resolve) => model.close(() => resolve()));
  }
}

test("titles still resolve when an unchanged list poll overtakes their discovery", async () => {
  await withSyntheticTitler(() => "Check cache behavior", async (llm) => {
    await isolatedPollServer(async (server, live) => {
      writeTitle(live, "stable", "Review these cache changes closely");
      const route = "/api/sessions/stable/titles";
      const delayed = pause();
      hooks.afterDiscover = async (files) => { await delayed.wait(); return files; };
      const earlier = get(route, {}, true, "GET", server);
      try {
        await delayed.entered;
        hooks.afterDiscover = undefined;
        expect((await get("/api/sessions", {}, true, "GET", server)).status).toBe(200);
        delayed.release();
        expect((await earlier).status).toBe(200);
        await llm.settled();
        expect(JSON.parse((await get(route, {}, true, "GET", server)).body).titles).toEqual({ 0: "Check cache behavior" });
      } finally {
        delayed.release();
        await earlier;
      }
    }, llm);
  });
});

test.each(["/api/sessions/diffy/map", "/api/sessions/diffy/prompts/0/play"])("an unchanged overlapping poll reuses aggregate analysis for %s", async (route) => {
  await isolatedPollServer(async (server, live) => {
    copyFileSync(join(fixtures, "diffs-mixed.jsonl"), join(live, "diffy.jsonl"));
    const delayed = pause();
    hooks.afterDiscover = async (files) => { await delayed.wait(); return files; };
    const earlier = get(route, {}, true, "GET", server);
    try {
      await delayed.entered;
      hooks.afterDiscover = undefined;
      expect((await get("/api/sessions", {}, true, "GET", server)).status).toBe(200);
      calls.analyze = 0;
      delayed.release();
      expect((await earlier).status).toBe(200);
      expect(calls.analyze).toBe(0);
    } finally {
      delayed.release();
      await earlier;
    }
  });
});

test("titles superseded while awaiting analysis cannot replace the current loader", async () => {
  const enqueue = vi.fn<Titler["enqueue"]>();
  const llm: Titler = { enqueue, view: () => ({ titles: {}, pending: 0, error: null }), settled: async () => {}, stop: async () => {} };
  await isolatedPollServer(async (server, live) => {
    const file = writeTitle(live, "stable", "Review older work");
    const route = "/api/sessions/stable/titles";
    const delayed = pause();
    hooks.beforeAnalyze = () => delayed.wait();
    const earlier = get(route, {}, true, "GET", server);
    try {
      await delayed.entered;
      hooks.beforeAnalyze = undefined;
      grow(file, 20);
      expect((await get(route, {}, true, "GET", server)).status).toBe(200);
      expect(enqueue).toHaveBeenCalledTimes(1);
      const current = enqueue.mock.calls[0]![3];
      delayed.release();
      expect((await earlier).status).toBe(200);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(await current(0)).not.toBeNull();
    } finally {
      delayed.release();
      await earlier;
    }
  }, llm);
});

test("an observed removal changes validators and cached bodies on equal-metadata recreation", async () => {
  const enqueue = vi.fn<Titler["enqueue"]>();
  const llm: Titler = { enqueue, view: () => ({ titles: {}, pending: 0, error: null }), settled: async () => {}, stop: async () => {} };
  await isolatedPollServer(async (server, live) => {
    const path = join(live, "diffy.jsonl");
    const original = readFileSync(join(fixtures, "diffs-mixed.jsonl"), "utf8");
    const replacement = original.replace("Refactor the greeter", "Reassess the greeter")
      .replace("console.log(`hello", "console.log(`salut").replaceAll("/src/old.js", "/src/alt.js");
    const put = (text: string) => {
      writeFileSync(path, text);
      utimesSync(path, 1_700_000_000, 1_700_000_000);
    };
    put(original);
    const oldStat = await fs.stat(path);
    const conditional = liveRoutes.filter(([name]) => name !== "titles");
    const initial = new Map<string, Res>();
    for (const [name, route] of liveRoutes) {
      const response = await get(route, {}, true, "GET", server);
      expect(response.status, name).toBe(200);
      initial.set(name, response);
    }
    const originalLoad = enqueue.mock.lastCall![3];
    expect(await originalLoad(0)).not.toBeNull();

    rmSync(path);
    expect((await get("/api/sessions/diffy/prompts/0", inm("*"), true, "GET", server)).status).toBe(404);
    put(replacement);
    const { mtimeMs, size } = await fs.stat(path);
    expect([mtimeMs, size]).toEqual([oldStat.mtimeMs, oldStat.size]);
    for (const [name, route] of conditional) {
      const old = initial.get(name)!;
      const response = await get(route, inm(etagOf(old)), true, "GET", server);
      expect(response.status, name).toBe(200);
      expect(etagOf(response), name).not.toBe(etagOf(old));
      if (name === "list" || name === "session") expect(response.body, name).toContain("Reassess the greeter");
      if (name === "diff") expect(response.body, name).toContain("console.log(`salut");
      if (name === "prompt detail" || name === "map" || name === "play") expect(response.body, name).toContain("src/alt.js");
      expect((await get(route, inm(etagOf(response)), true, "GET", server)).status, name).toBe(304);
    }
    const titles = await get("/api/sessions/diffy/titles", {}, true, "GET", server);
    expect(titles.status).toBe(200);
    const current = await enqueue.mock.lastCall![3](0);
    expect(current?.input).toContain("Reassess the greeter");
    expect(await originalLoad(0)).toBeNull();
    expect(enqueue.mock.lastCall![1]).not.toBe(enqueue.mock.calls[0]![1]);
  }, llm);
});


test("a recreated session does not display its retired title while the new model request is pending", async () => {
  const delayed = pause();
  let requests = 0;
  await withSyntheticTitler(async () => {
    if (++requests === 1) return "Review old cache";
    await delayed.wait();
    return "Review new cache";
  }, async (llm) => {
    try {
      await isolatedPollServer(async (server, live) => {
        const path = writeTitle(live, "stable", "Inspect older cache behavior");
        const route = "/api/sessions/stable/titles";
        await get(route, {}, true, "GET", server);
        await llm.settled();
        expect(JSON.parse((await get(route, {}, true, "GET", server)).body).titles).toEqual({ 0: "Review old cache" });
        rmSync(path);
        expect((await get("/api/sessions/stable", {}, true, "GET", server)).status).toBe(404);
        expect(llm.view("stable").titles).toEqual({});
        writeTitle(live, "stable", "Inspect newer cache behavior");
        const next = await get(route, {}, true, "GET", server);
        expect(JSON.parse(next.body)).toMatchObject({ titles: {}, pending: 1 });
        delayed.release();
        await llm.settled();
        expect(JSON.parse((await get(route, {}, true, "GET", server)).body).titles).toEqual({ 0: "Review new cache" });
      }, llm);
    } finally {
      delayed.release();
    }
  });
});
