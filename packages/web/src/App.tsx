import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FileDiff, GitCrosscheckResponse, ImportMapResponse, PlayResponse, PromptDetail, SessionAnalysis, SessionsResponse } from "@lgtm/core";
import { errorMessage, fetchFileDiff, fetchGitCrosscheck, fetchImportMap, fetchPlay, fetchPromptDetail, fetchSession, fetchSessions } from "./api";
import { DiffView } from "./DiffView";
import { ErrorBoundary } from "./ErrorBoundary";
import { GitView } from "./GitView";
import { LiveContext, LiveIndicator, useLive, useLiveStatus, type Load } from "./LiveView";
import { readPaused, writePaused } from "./live";
import { MapView } from "./MapView";
import { PlayView } from "./PlayView";
import { PromptTable } from "./PromptTable";
import { SessionList } from "./SessionList";
import { StepsView } from "./StepsView";
import { sessionStore, tokenAtLocation, tokenFromHash } from "./token";
import { escapeToList, type Show } from "./triage";
import { lastListHref, parseRoute, routeHref, setLastListRoute, type Route } from "./viewmodel";

type ReturnTo = (href: string, focusHref?: string) => void;
type ReturnFocus = { href: string; focusHref?: string; origin: Element | null; tokenVersion: number };

/** A keyboard return is the only navigation that requests focus. */
function useEscapeTo(onReturn: ReturnTo, href: string, focusHref?: string, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    const on = (e: KeyboardEvent) => {
      if (!escapeToList(e)) return;
      e.preventDefault();
      onReturn(href, focusHref);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onReturn, href, focusHref, enabled]);
}

/** Keep watching the destination only while its data is loading and the user hasn't moved focus. */
function restoreReturnFocus(content: HTMLElement, focusHref?: string): () => void {
  let focused: HTMLElement | null = null;
  const onFocus = (event: FocusEvent) => { if (event.target !== focused) stop(); };
  const stop = () => {
    observer.disconnect();
    document.removeEventListener("focusin", onFocus);
  };
  const focus = (target: HTMLElement) => {
    const previous = focused;
    focused = target;
    target.focus();
    if (document.activeElement === target) return true;
    focused = previous;
    return false;
  };
  const update = () => {
    if (focused?.isConnected && document.activeElement !== focused) {
      stop();
      return;
    }
    const preferred = focusHref && [...content.querySelectorAll<HTMLAnchorElement>("a[href]")]
      .find((a) => a.getAttribute("href") === focusHref);
    if (preferred && focus(preferred)) {
      stop();
      return;
    }
    const fallback = content.querySelector<HTMLElement>("h2[tabindex], p > a[href]");
    if (fallback && document.activeElement !== fallback) focus(fallback);
    if (!content.querySelector("[data-route-loading]")) stop();
  };
  const observer = new MutationObserver(update);
  observer.observe(content, { childList: true, subtree: true });
  document.addEventListener("focusin", onFocus);
  update();
  return stop;
}

function Status<T>({ res, back, backLabel = "← Back to steps", statusHeading, children }: { res: Load<T>; back?: string; backLabel?: string; statusHeading?: string; children: (data: T) => React.ReactNode }) {
  const link = back ? <p><a href={back}>{backLabel}</a></p> : null;
  if (res.state !== "ok" && statusHeading) {
    const loading = res.state === "loading";
    return (
      <h2 className={`repo-summary ${loading ? "muted" : "error"}`} tabIndex={-1} aria-label={statusHeading} data-route-loading={loading || undefined}>
        <span role={loading ? "status" : "alert"}>{res.state === "error" ? res.message : "Loading…"}</span>
      </h2>
    );
  }
  if (res.state === "loading") return <>{link}<p className="muted" role="status" data-route-loading>Loading…</p></>;
  if (res.state === "error") return <>{link}<p className="error" role="alert">{res.message}</p></>;
  return <>{children(res.data)}</>;
}

function ListView({ token, show, worktree }: { token: string | null; show: Show; worktree?: string }) {
  const res = useLive<SessionsResponse>((e, s) => fetchSessions(token, e, s), "list");
  return <Status res={res} statusHeading="Sessions">{(d) => <SessionList data={d} show={show} {...(worktree !== undefined ? { worktree } : {})} />}</Status>;
}

function SessionView({ token, id, show, onReturn }: { token: string | null; id: string; show: Show; onReturn: ReturnTo }) {
  const res = useLive<SessionAnalysis>((e, s) => fetchSession(token, id, e, s), `s:${id}`);
  const onEscape = useCallback(() => onReturn(lastListHref(), routeHref({ kind: "session", id })), [onReturn, id]);
  return (
    <>
      <p>
        <a href={lastListHref()}>&larr; All sessions</a>{" · "}
        <a href={routeHref({ kind: "map", id, index: null })}>Map</a>{" · "}
        <a href={routeHref({ kind: "git", id })}>Git cross-check</a>
      </p>
      <Status res={res}>{(d) => <PromptTable key={d.sessionId} session={d} show={show} token={token} onEscape={onEscape} />}</Status>
    </>
  );
}

function StepsRoute({ token, id, index, onReturn }: { token: string | null; id: string; index: number; onReturn: ReturnTo }) {
  const sessionHref = routeHref({ kind: "session", id });
  useEscapeTo(onReturn, sessionHref, routeHref({ kind: "steps", id, index }));
  const res = useLive<PromptDetail>((e, s) => fetchPromptDetail(token, id, index, e, s), `p:${id}:${index}`);
  return (
    <>
      <p><a href={sessionHref}>&larr; Back to session</a></p>
      <Status res={res}>
        {(d) => <StepsView sessionId={id} detail={d} showBackLink={false} onOpenFile={(path) => { window.location.hash = routeHref({ kind: "diff", id, index, path }); }} />}
      </Status>
    </>
  );
}

function DiffRoute({ token, id, index, path, onReturn }: { token: string | null; id: string; index: number; path: string; onReturn: ReturnTo }) {
  const res = useLive<FileDiff>((e, s) => fetchFileDiff(token, id, index, path, e, s), `d:${id}:${index}:${path}`);
  // Escape goes back to the steps of this prompt (not while typing in a field).
  useEscapeTo(onReturn, routeHref({ kind: "steps", id, index }));
  return (
    <Status res={res} back={routeHref({ kind: "steps", id, index })}>
      {(d) => <DiffView sessionId={id} index={index} diff={d} />}
    </Status>
  );
}

function MapRoute({ token, id, index, onReturn }: { token: string | null; id: string; index: number | null; onReturn: ReturnTo }) {
  useEscapeTo(onReturn, routeHref({ kind: "session", id }), routeHref({ kind: "map", id, index }));
  const res = useLive<ImportMapResponse>((e, s) => fetchImportMap(token, id, index, e, s), `m:${id}:${index ?? "all"}`);
  return <Status res={res} back={routeHref({ kind: "session", id })} backLabel="← Back to session">{(d) => <MapView sessionId={id} map={d} />}</Status>;
}

function PlayRoute({ token, id, index, beat, onReturn }: { token: string | null; id: string; index: number; beat: number; onReturn: ReturnTo }) {
  const mapRes = useLive<ImportMapResponse>((e, s) => fetchImportMap(token, id, index, e, s), `m:${id}:${index}`);
  const playRes = useLive<PlayResponse>((e, s) => fetchPlay(token, id, index, e, s), `p:${id}:${index}`);
  const mapHref = routeHref({ kind: "map", id, index });
  const loading = mapRes.state === "loading" || (mapRes.state === "ok" && playRes.state === "loading");
  const playHref = routeHref({ kind: "play", id, index, beat: 1 });
  const onEscape = useCallback(() => onReturn(mapHref, playHref), [onReturn, mapHref, playHref]);
  useEscapeTo(onReturn, mapHref, playHref, loading);
  return (
    <Status res={mapRes} back={mapHref} backLabel="← Back to map">
      {(mapData) => (
        <Status res={playRes} back={mapHref} backLabel="← Back to map">
          {(playData) => (
            <PlayView sessionId={id} map={mapData} play={playData} initialBeat={beat} onEscape={onEscape} />
          )}
        </Status>
      )}
    </Status>
  );
}

function GitRoute({ token, id, onReturn }: { token: string | null; id: string; onReturn: ReturnTo }) {
  useEscapeTo(onReturn, routeHref({ kind: "session", id }), routeHref({ kind: "git", id }));
  const [tick, setTick] = useState(0);
  const [res, setRes] = useState<Load<GitCrosscheckResponse>>({ state: "loading" });
  useEffect(() => {
    const ac = new AbortController();
    setRes({ state: "loading" });
    fetchGitCrosscheck(token, id, null, ac.signal).then(
      (r) => { if (r.kind === "ok") setRes({ state: "ok", data: r.data }); },
      (e) => { if (!ac.signal.aborted) setRes({ state: "error", message: errorMessage(e) }); },
    );
    return () => ac.abort();
  }, [token, id, tick]);
  return <Status res={res} back={routeHref({ kind: "session", id })} backLabel="← Back to session">{(d) => <GitView data={d} onRefresh={() => setTick((t) => t + 1)} />}</Status>;
}

function Routed({ token, route, onReturn }: { token: string | null; route: Route; onReturn: ReturnTo }) {
  switch (route.kind) {
    case "session":
      return <SessionView token={token} id={route.id} show={route.show ?? "all"} onReturn={onReturn} />;
    case "steps":
      return <StepsRoute token={token} id={route.id} index={route.index} onReturn={onReturn} />;
    case "diff":
      return <DiffRoute token={token} id={route.id} index={route.index} path={route.path} onReturn={onReturn} />;
    case "map":
      return <MapRoute token={token} id={route.id} index={route.index} onReturn={onReturn} />;
    case "play":
      return <PlayRoute token={token} id={route.id} index={route.index} beat={route.beat} onReturn={onReturn} />;
    case "git":
      return <GitRoute token={token} id={route.id} onReturn={onReturn} />;
    case "list":
      return <ListView token={token} show={route.show ?? "all"} {...(route.worktree !== undefined ? { worktree: route.worktree } : {})} />;
  }
}

function routeAtLocation(): Route {
  const route = parseRoute(window.location.hash);
  if (route.kind === "list") setLastListRoute(route);
  return route;
}

export function App({ token: initialToken }: { token: string | null }) {
  const [{ route, token, tokenVersion, ready }, setLocation] = useState(() => ({
    route: routeAtLocation(),
    token: initialToken,
    tokenVersion: 0,
    ready: tokenFromHash(window.location.hash) === null,
  }));
  useEffect(() => {
    const onHashChange = () => {
      const resolved = tokenAtLocation();
      const route = routeAtLocation();
      setLocation((current) => {
        const token = resolved.stripHash ? resolved.token : current.token;
        const tokenChanged = token !== current.token;
        if (current.ready && !tokenChanged && routeHref(route) === routeHref(current.route)) return current;
        const tokenVersion = current.tokenVersion + (tokenChanged ? 1 : 0);
        return { route, token, tokenVersion, ready: true };
      });
    };
    window.addEventListener("hashchange", onHashChange);
    // Catch a change between the bootstrap token read and this subscription.
    onHashChange();
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  const mainRef = useRef<HTMLElement>(null);
  const returnFocus = useRef<ReturnFocus | null>(null);
  const routeKey = routeHref(route);
  const onReturn = useCallback<ReturnTo>((href, focusHref) => {
    returnFocus.current = { href, ...(focusHref !== undefined ? { focusHref } : {}), origin: document.activeElement, tokenVersion };
    window.location.hash = href;
  }, [tokenVersion]);
  useLayoutEffect(() => {
    const pending = returnFocus.current;
    returnFocus.current = null;
    const main = mainRef.current;
    if (!pending || !main || !ready || pending.href !== routeKey || pending.tokenVersion !== tokenVersion) return;
    if (document.activeElement !== pending.origin && document.activeElement !== document.body) return;
    return restoreReturnFocus(main, pending.focusHref);
  }, [ready, routeKey, tokenVersion]);
  const [paused, setPaused] = useState<boolean>(() => readPaused(sessionStore()));
  const [status, report] = useLiveStatus();
  const ctx = useMemo(() => ({ paused, report }), [paused, report]);
  const toggle = () => {
    writePaused(sessionStore(), !paused);
    setPaused(!paused);
  };
  return (
    <LiveContext.Provider value={ctx}>
      <header className="top">
        <h1><a href={routeHref({ kind: "list" })}>lgtm-review</a></h1>
        <LiveIndicator paused={paused} status={status} onToggle={toggle} />
      </header>
      <main ref={mainRef}>
        {ready && (
          <ErrorBoundary routeKey={routeKey}>
            <Routed key={tokenVersion} token={token} route={route} onReturn={onReturn} />
          </ErrorBoundary>
        )}
      </main>
    </LiveContext.Provider>
  );
}
