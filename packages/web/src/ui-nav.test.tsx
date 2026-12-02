// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, test, vi } from "vitest";
import type { GitCrosscheckResponse } from "@lgtm/core";
import { App } from "./App";
import { GitView } from "./GitView";
import { PromptTable } from "./PromptTable";
import { SessionList } from "./SessionList";
import { click, mount, press } from "./testing/dom";
import { makeMap, makePlay, makePrompt, makeSession, makeSummary } from "./testing/fixtures";
import { resolveToken, sessionStore } from "./token";

const TOKEN = "t".repeat(32);

async function mountAt(hash: string): Promise<HTMLElement> {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  window.location.hash = hash;
  return mount(<App token={TOKEN} />);
}

describe("token refresh while App is running", () => {
  const refreshedToken = "r".repeat(32);

  async function changeHash(hash: string): Promise<void> {
    await act(async () => {
      const changed = new Promise<void>((resolve) => window.addEventListener("hashchange", () => resolve(), { once: true }));
      window.location.hash = hash;
      await changed;
    });
  }

  function listResponse(title: string, etag = '"list"'): Response {
    return Response.json({ dir: "/repo", sessions: [makeSummary({ title })] }, { headers: { ETag: etag } });
  }

  test("reconciles a token fragment already present when App subscribes", async () => {
    // Simulate a fragment that changed after bootstrap, with its event already dispatched.
    window.history.replaceState(null, "", "/#k=" + refreshedToken);
    const hashesAtRequest: string[] = [];
    const fetcher = vi.fn(async (_path: string, init?: RequestInit) => {
      hashesAtRequest.push(window.location.hash);
      return new Headers(init?.headers).get("X-Lgtm-Token") === refreshedToken
        ? listResponse("Ready on subscribe")
        : new Response(null, { status: 403 });
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      const app = await mount(<App token={TOKEN} />);
      expect(window.location.hash).toBe("");
      expect(app.textContent).toContain("Ready on subscribe");
      expect(hashesAtRequest).toEqual([""]);
    } finally {
      window.history.replaceState(null, "", "/");
      window.sessionStorage.removeItem("lgtm-token");
      vi.unstubAllGlobals();
    }
  });

  test("a new fragment retries a rejected list without reload or adding another history entry", async () => {
    window.history.replaceState(null, "", "/review/?local=1#/");
    resolveToken(`#k=${TOKEN}`, sessionStore());
    const fetcher = vi.fn(async (_path: string, init?: RequestInit) =>
      new Headers(init?.headers).get("X-Lgtm-Token") === refreshedToken
        ? listResponse("Authorized session")
        : new Response(null, { status: 403 }),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      const app = await mount(<App token={TOKEN} />);
      const header = app.querySelector("header");
      const historyLength = window.history.length;
      expect(app.querySelector('[role="alert"]')?.textContent).toBe("Open the URL printed by lgtm-review");
      expect(fetcher).toHaveBeenCalledTimes(1);

      await changeHash(`#k=${refreshedToken}`);

      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(fetcher.mock.calls[1]?.[0]).toBe("api/sessions");
      expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get("X-Lgtm-Token")).toBe(refreshedToken);
      expect(app.querySelector('[role="alert"]')).toBeNull();
      expect(app.textContent).toContain("Authorized session");
      expect(app.querySelector("header")).toBe(header);
      expect(window.location.pathname + window.location.search).toBe("/review/?local=1");
      expect(window.location.hash).toBe("");
      expect(window.history.length).toBe(historyLength + 1);
      expect(resolveToken("", sessionStore()).token).toBe(refreshedToken);
      for (const link of app.querySelectorAll("a[href]")) expect(link.getAttribute("href")).not.toContain(refreshedToken);
    } finally {
      window.history.replaceState(null, "", "/");
      window.sessionStorage.removeItem("lgtm-token");
      vi.unstubAllGlobals();
    }
  });

  test("a refreshed in-memory token survives navigation and malformed fragments with blocked storage", async () => {
    window.history.replaceState(null, "", "/#/session/s1");
    const blockedStore = vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
    const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
      if (new Headers(init?.headers).get("X-Lgtm-Token") !== refreshedToken) return new Response(null, { status: 403 });
      if (path === "api/sessions") return listResponse("In-memory list");
      if (path === "api/sessions/s1") return Response.json(makeSession([makePrompt(0)], { title: "In-memory session" }));
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      const app = await mount(<App token={TOKEN} />);
      await changeHash(`#k=${refreshedToken}`);
      expect(window.location.hash).toBe("");
      expect(app.textContent).toContain("In-memory list");

      await changeHash("#/session/s1");
      expect(app.textContent).toContain("In-memory session");
      await changeHash("#k=short");
      expect(app.textContent).toContain("In-memory list");
      await changeHash("#/session/s1");
      expect(app.textContent).toContain("In-memory session");
      for (const [, init] of fetcher.mock.calls.slice(1)) {
        expect(new Headers(init?.headers).get("X-Lgtm-Token")).toBe(refreshedToken);
      }
    } finally {
      blockedStore.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test("token rotation resets the previous list data and validator", async () => {
    window.history.replaceState(null, "", "/#/");
    let resolveList!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { resolveList = resolve; });
    const fetcher = vi.fn(async (_path: string, init?: RequestInit) =>
      new Headers(init?.headers).get("X-Lgtm-Token") === refreshedToken ? pending : listResponse("Previous list"),
    );
    vi.stubGlobal("fetch", fetcher);
    try {
      const app = await mount(<App token={TOKEN} />);
      expect(app.textContent).toContain("Previous list");

      await changeHash(`#k=${refreshedToken}`);
      expect(app.textContent).not.toContain("Previous list");
      expect(app.querySelector("main")?.textContent).toBe("Loading…");
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get("If-None-Match")).toBeNull();

      await act(async () => resolveList(listResponse("Refreshed list", '"updated"')));
      expect(app.textContent).toContain("Refreshed list");

      await changeHash("#k=" + refreshedToken);
      expect(window.location.hash).toBe("");
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(app.textContent).toContain("Refreshed list");
    } finally {
      window.sessionStorage.removeItem("lgtm-token");
      vi.unstubAllGlobals();
    }
  });
});

describe("escape one level up", () => {
  test("Escape on Steps goes to the session page; an input and Ctrl do not", async () => {
    try {
      const hash = "#/session/s1/prompt/2";
      await mountAt(hash);
      const input = document.createElement("input");
      document.body.append(input);
      input.focus();
      await press("Escape", {}, input);
      expect(window.location.hash).toBe(hash);
      input.remove();
      await press("Escape", { ctrlKey: true }, document.body);
      expect(window.location.hash).toBe(hash);
      await press("Escape", {}, document.body);
      expect(window.location.hash).toBe("#/session/s1");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("Escape on the session map goes to the session page", async () => {
    try {
      await mountAt("#/session/s1/map");
      await press("Escape", {}, document.body);
      expect(window.location.hash).toBe("#/session/s1");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("Escape on a prompt map goes to the session page", async () => {
    try {
      await mountAt("#/session/s1/prompt/2/map");
      await press("Escape", {}, document.body);
      expect(window.location.hash).toBe("#/session/s1");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("Escape on Git goes to the session page", async () => {
    try {
      await mountAt("#/session/s1/git");
      await press("Escape", {}, document.body);
      expect(window.location.hash).toBe("#/session/s1");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("Escape on Diff goes to Steps, and not while typing", async () => {
    try {
      const hash = "#/session/s1/prompt/4/diff?path=src%2Fa.ts";
      await mountAt(hash);
      const input = document.createElement("input");
      document.body.append(input);
      input.focus();
      await press("Escape", {}, input);
      expect(window.location.hash).toBe(hash);
      input.remove();
      await press("Escape", {}, document.body);
      expect(window.location.hash).toBe("#/session/s1/prompt/4");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("Play does not take the one-level-up handler", async () => {
    try {
      const hash = "#/session/s1/prompt/2/play";
      await mountAt(hash);
      await press("Escape", {}, document.body);
      expect(window.location.hash).toBe(hash);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Escape in Play", () => {
  const playHash = "#/session/s1/prompt/2/play";
  const mapHash = "#/session/s1/prompt/2/map";
  const mapPath = "api/sessions/s1/map?prompt=2";
  const playPath = "api/sessions/s1/prompts/2/play";

  async function mountPlay({ pending, mapError = false }: { pending?: "map" | "play"; mapError?: boolean } = {}): Promise<HTMLElement> {
    const waiting = new Promise<Response>(() => {});
    vi.stubGlobal("fetch", async (path: string) => {
      if (path === mapPath) {
        if (mapError) return new Response(null, { status: 404 });
        if (pending === "map") return waiting;
        return Response.json(makeMap({ sessionId: "s1", prompt: 2 }));
      }
      if (path === playPath) {
        if (pending === "play") return waiting;
        return Response.json({ ...makePlay([{}]), sessionId: "s1", prompt: 2 });
      }
      return new Response(null, { status: 404 });
    });
    window.history.replaceState(null, "", playHash);
    return mount(<App token={TOKEN} />);
  }

  test.each(["map", "play"] as const)("returns to the prompt map while %s is loading", async (pending) => {
    const input = document.createElement("input");
    try {
      const app = await mountPlay({ pending });
      expect(app.querySelector('main [role="status"]')?.textContent).toBe("Loading…");
      expect(app.querySelector("main a")?.getAttribute("href")).toBe(mapHash);

      document.body.append(input);
      input.focus();
      expect((await press("Escape", {}, input)).defaultPrevented).toBe(false);
      expect((await press("Escape", { ctrlKey: true }, document.body)).defaultPrevented).toBe(false);
      expect(window.location.hash).toBe(playHash);

      expect((await press("Escape", {}, document.body)).defaultPrevented).toBe(true);
      expect(window.location.hash).toBe(mapHash);
    } finally {
      input.remove();
      vi.unstubAllGlobals();
    }
  });

  test("keeps the Play route when a visible map error precedes the Play response", async () => {
    try {
      const app = await mountPlay({ pending: "play", mapError: true });
      expect(app.querySelector('main [role="alert"]')?.textContent).toContain("Not found");
      expect((await press("Escape", {}, document.body)).defaultPrevented).toBe(false);
      expect(window.location.hash).toBe(playHash);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("the loaded Play view handles Escape via Done", async () => {
    try {
      const app = await mountPlay();
      expect(app.querySelector('button[aria-label="Done"]')).not.toBeNull();
      expect((await press("Escape", {}, document.body)).defaultPrevented).toBe(true);
      expect(window.location.hash).toBe(mapHash);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("table scroll", () => {
  test("prompt table, session list and git view put every table inside .table-scroll", async () => {
    const prompt = await mount(
      <PromptTable session={makeSession([makePrompt(0), makePrompt(1, { inheritedFrom: "abcdef01", text: "from earlier" })])} />,
    );
    await click(prompt.querySelector("button.inherited-toggle")!);
    const promptTables = prompt.querySelectorAll("table");
    expect(promptTables.length).toBe(2);
    for (const table of promptTables) expect(table.closest(".table-scroll")).not.toBeNull();

    const list = await mount(<SessionList data={{ dir: "/repo", sessions: [makeSummary()] }} />);
    const listTables = list.querySelectorAll("table");
    expect(listTables.length).toBe(1);
    for (const table of listTables) expect(table.closest(".table-scroll")).not.toBeNull();

    const gitData: GitCrosscheckResponse = {
      sessionId: "s",
      available: true,
      ref: "main",
      since: null,
      until: null,
      commitCount: 0,
      uncommitted: [{ path: "src/a.ts", status: "M", inLog: false }],
      committed: [],
      notInGit: [],
      outsideRepo: 0,
      truncated: false,
      notes: [],
    };
    const git = await mount(<GitView data={gitData} />);
    const gitTables = git.querySelectorAll("table");
    expect(gitTables.length).toBe(1);
    for (const table of gitTables) expect(table.closest(".table-scroll")).not.toBeNull();
  });
});
