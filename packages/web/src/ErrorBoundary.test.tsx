// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { click } from "./testing/dom";
import { makeDetail, makeSummary } from "./testing/fixtures";

const runtime = vi.hoisted(() => ({
  root: undefined as Root | undefined,
  fail: true,
  canary: "SYNTHETIC_CAUGHT_RENDER_VALUE",
}));

vi.mock("react-dom/client", async (load) => {
  const client = await load<typeof import("react-dom/client")>();
  return {
    ...client,
    createRoot: (...args: Parameters<typeof client.createRoot>) => {
      runtime.root = client.createRoot(...args);
      return runtime.root;
    },
  };
});

vi.mock("./StepsView", () => ({
  StepsView: () => {
    if (runtime.fail) throw new Error(runtime.canary);
    return <h2>Recovered steps</h2>;
  },
}));

async function changeHash(hash: string): Promise<void> {
  await act(async () => {
    window.history.replaceState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

test("the real root recovers a throwing descendant with the refreshed in-memory token", async () => {
  const oldToken = "o".repeat(32);
  const freshToken = "n".repeat(32);
  const stepsRoute = "#/session/s1/prompt/0";
  const stepTokens: (string | null)[] = [];
  const errors: string[] = [];
  const storage = vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const onError = (event: ErrorEvent) => { errors.push(event.message); };
  window.addEventListener("error", onError);
  const host = document.createElement("div");
  host.id = "root";
  document.body.append(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "api/sessions") return Response.json({ dir: "/synthetic", sessions: [makeSummary()] });
    if (path === "api/sessions/s1/prompts/0") {
      const token = new Headers(init?.headers).get("X-Lgtm-Token");
      stepTokens.push(token);
      if (token === freshToken) return Response.json(makeDetail());
      return new Response(null, { status: 403 });
    }
    return new Response(null, { status: 404 });
  });
  try {
    await changeHash(`#k=${oldToken}`);
    await act(async () => { await import("./main"); });
    const header = host.querySelector("header");
    await changeHash(`#k=${freshToken}`);
    expect(window.location.hash).toBe("");
    await changeHash(stepsRoute);
    const checkFallback = () => {
      expect(host.querySelector('[role="alert"]')?.textContent).toBe("This view could not be displayed.");
      expect(host.querySelector("button.more")?.textContent).toBe("Retry");
      expect(host.textContent).not.toContain(runtime.canary);
      expect(window.location.hash).toBe(stepsRoute);
    };
    checkFallback();
    await click(host.querySelector("button.more")!);
    checkFallback();
    runtime.fail = false;
    await click(host.querySelector("button.more")!);
    expect(host.querySelector("h2")?.textContent).toBe("Recovered steps");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector("header")).toBe(header);
    expect(window.location.hash).toBe(stepsRoute);
    expect(stepTokens).toEqual([freshToken, freshToken, freshToken]);
    expect(consoleError.mock.calls.map((args) => args.map(String).join(" "))).toEqual([
      "This view could not be displayed.", "This view could not be displayed.",
    ]);
    expect(errors).toEqual([]);
    expect(host.textContent).not.toContain(freshToken);
    expect([...host.querySelectorAll("a")].map((link) => link.href).join(" ")).not.toContain(freshToken);
  } finally {
    await act(async () => { runtime.root?.unmount(); });
    window.removeEventListener("error", onError);
    window.history.replaceState(null, "", "/");
    host.remove();
    storage.mockRestore();
    consoleError.mockRestore();
    vi.unstubAllGlobals();
  }
});
