import { randomUUID } from "node:crypto";
import { constants, realpathSync } from "node:fs";
import { access, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { discoverRootSessions, gitCrosscheck, loadRepoScripts, projectDirFor, subagentStamp, type SessionFile, type SessionRoot } from "@lgtm/core/node";
import { buildBeats, condenseForTitle, inheritedSource, markInherited, needsAttention, ownershipRanks } from "@lgtm/core";
import type { Analyzer, GitCrosscheckResponse, ImportMapResponse, PlayResponse, PromptDetail, RedactOptions, SessionAnalysis, SessionSummary, Status } from "@lgtm/core";
import { planImportMap, toRepoRelative } from "./map.js";
import { osUsernames } from "./export.js";
import { repoDirOpts } from "./paths.js";
import { sortSessions } from "./format.js";
import { debugSessionReadFailure, readSession, readSessionDetail } from "./sessions.js";
import { etagFor, ifNoneMatch, sendJson, sendNotModified, type ApiHandler } from "./http.js";
import { logInternalError } from "./log.js";
import type { ServerOptions } from "./server.js";

/**
 * Counts only non-inherited prompts; `inheritedCount` and `forkOf` describe the rest. `all` (the project's sessions)
 * only serves the `forkOf` tie-break (ownership order); without it ties go to the smallest session id.
 */
export function summarize(s: SessionAnalysis, all: readonly SessionAnalysis[] = []): SessionSummary {
  const statusCounts: Record<Status, number> = { checked: 0, unchecked: 0, failing: 0, "no-changes": 0 };
  let inheritedCount = 0;
  let attentionCount = 0;
  for (const p of s.prompts) {
    if (p.inheritedFrom !== undefined) {
      inheritedCount++;
    } else {
      statusCounts[p.status]++;
      if (needsAttention(p)) attentionCount++;
    }
  }
  // forkOf: shared rule (most inherited prompts; ties to the earlier owner)
  const forkOf = inheritedSource(s.prompts, all.length > 0 ? ownershipRanks(all) : undefined)?.from;
  return {
    id: s.sessionId,
    title: s.title,
    branch: s.branch,
    startedAt: s.startedAt,
    promptCount: s.prompts.length - inheritedCount,
    statusCounts,
    warningCount: s.warnings.length,
    inheritedCount,
    attentionCount,
    ...(forkOf !== undefined ? { forkOf } : {}),
    ...(s.archived ? { archived: true } : {}),
    ...(s.worktree !== undefined ? { worktree: s.worktree } : {}),
  };
}

/** Total estimated size (`Analyzer.detailBytes`) of the cached detail analyses; least recently used go first. */
export const DETAIL_CACHE_BYTES = 50 * 1024 * 1024;

type FileVersion = Readonly<SessionFile & { key: string; version: string }>;
type PollFile = Readonly<FileVersion & { lifetime: string }>;

interface Selection {
  readonly id: string;
  readonly lifetime: string;
  readonly selectedAfter: number;
  readonly key: string;
  hasTitles: boolean;
}

interface ProjectPoll {
  readonly files: readonly PollFile[];
  readonly stamp: string;
  readonly generation: symbol | undefined;
}

interface DetailEntry {
  analysis: SessionAnalysis;
  analyzer: Analyzer;
  details: PromptDetail[];
  bytes: number;
}

const INDEX_RE = /^(?:0|[1-9]\d{0,8})$/;

type PathParam = { ok: true; value: string } | { ok: false };

/** Reads the single `path` query parameter: raw split (no `+` -> space), percent-decoded once, `\` -> `/`. */
function pathParam(rawUrl: string): PathParam {
  const q = rawUrl.split("#", 1)[0]!.split("?").slice(1).join("?");
  let found: string | undefined;
  for (const part of q.split("&")) {
    const eq = part.indexOf("=");
    if ((eq < 0 ? part : part.slice(0, eq)) !== "path") continue;
    if (found !== undefined || eq < 0) return { ok: false };
    try {
      found = decodeURIComponent(part.slice(eq + 1));
    } catch {
      return { ok: false };
    }
  }
  if (found === undefined || found === "" || found.includes("\0")) return { ok: false };
  return { ok: true, value: found.replaceAll("\\", "/") };
}

/** Route template of a matched API path: placeholders only, so the session id and the prompt index are never logged. */
function routeTemplate(m: RegExpExecArray): string {
  if (m[1] === undefined) return "/api/sessions";
  if (m[4] !== undefined) return "/api/sessions/:id/map";
  if (m[5] !== undefined) return "/api/sessions/:id/git";
  if (m[6] !== undefined) return "/api/sessions/:id/titles";
  if (m[3] === "/diff") return "/api/sessions/:id/prompts/:n/diff";
  if (m[3] === "/play") return "/api/sessions/:id/prompts/:n/play";
  if (m[2] !== undefined) return "/api/sessions/:id/prompts/:n";
  return "/api/sessions/:id";
}

/** JSON API over the analysis of the repo's sessions. Analysis is cached per `path + mtime + size` of the session file and of its subagent files. */
export function createApi(opts: ServerOptions): ApiHandler {
  const roots: SessionRoot[] = opts.roots ?? [{ dir: opts.dir, worktree: ".", projectDir: projectDirFor(opts.dir, opts.projectsDir), archiveDir: opts.archiveDir ?? null }];
  const summaryCache = new Map<string, { key: string; analysis: Promise<SessionAnalysis> }>();
  const loggedWarnings = new Set<string>();
  const selections = new Map<string, Selection>();
  const serverId = randomUUID();
  let nextLifetime = 0;
  let nextRequest = 0;
  let acceptedRequest = 0;
  let acceptedMetadata: string | undefined;
  let generation = Symbol();
  let allAnalysesCache: Promise<SessionAnalysis[]> | null = null;

  async function discover(): Promise<SessionFile[]> {
    const warnings: string[] = [];
    try {
      return await discoverRootSessions(roots, warnings);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    } finally {
      for (const w of warnings) {
        if (!loggedWarnings.has(w)) {
          loggedWarnings.add(w);
          console.error(`warning: ${w}`);
        }
      }
    }
  }

  // Detail analyses (steps + diff material), LRU by estimated bytes, keyed like the summary cache.
  const detailCache = new Map<string, { key: string; entry: Promise<DetailEntry>; bytes: number }>();

  function trimDetailCache(keep: string): void {
    let total = 0;
    for (const v of detailCache.values()) total += v.bytes;
    for (const [k, v] of detailCache) {
      if (total <= DETAIL_CACHE_BYTES) break;
      if (k === keep) continue;
      detailCache.delete(k);
      total -= v.bytes;
    }
  }

  /** mtime:ctime:size from stat if readable, '-' if missing, or a changing error token if unreadable (fail closed). */
  async function statFingerprint(path: string): Promise<string> {
    try {
      await access(path, constants.R_OK);
      const st = await stat(path);
      return `${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return "-";
      return `err:${Date.now()}:${Math.random()}`;
    }
  }

  /** Cheap fingerprint of the exact inputs loadRepoScripts reads: package.json, Makefile, and scripts/ */
  async function repoScriptsStamp(root: string): Promise<string> {
    const pkg = await statFingerprint(join(root, "package.json"));
    const mk = await statFingerprint(join(root, "Makefile"));
    const sc = await statFingerprint(join(root, "scripts"));
    return `${root}:${pkg}:${mk}:${sc}`;
  }

  async function detailFor(f: PollFile): Promise<DetailEntry | null> {
    const key = `${f.key}\0${f.lifetime}`;
    let hit = detailCache.get(f.path);
    if (hit && hit.key === key) {
      detailCache.delete(f.path); // refresh recency
      detailCache.set(f.path, hit);
    } else {
      const entry = loadRepoScripts(f.root ?? opts.dir).then(async (repo): Promise<DetailEntry> => {
        const { analysis, analyzer } = await readSessionDetail(f, repo);
        const details = analyzer.details();
        return { analysis, analyzer, details, bytes: analyzer.detailBytes() };
      });
      const slot = { key, entry, bytes: 0 };
      hit = slot;
      detailCache.set(f.path, slot);
      entry.then(
        (e) => {
          slot.bytes = e.bytes;
          if (detailCache.get(f.path) === slot) trimDetailCache(f.path);
        },
        (error) => {
          if (detailCache.get(f.path) === slot) detailCache.delete(f.path);
          debugSessionReadFailure("api-detail", error);
        },
      );
    }
    try {
      return await hit.entry;
    } catch {
      return null;
    }
  }

  async function analysisFor(f: PollFile, pollGeneration: symbol | undefined): Promise<SessionAnalysis | null> {
    const key = `${f.key}\0${f.lifetime}`;
    const current = pollGeneration === generation;
    let entry = current ? summaryCache.get(f.path) : undefined;
    if (!entry || entry.key !== key) {
      const analysis = loadRepoScripts(f.root ?? opts.dir).then((repo) => readSession(f, repo));
      const slot = { key, analysis };
      entry = slot;
      if (current) summaryCache.set(f.path, slot);
      analysis.catch((error) => {
        if (current && summaryCache.get(f.path) === slot) summaryCache.delete(f.path);
        debugSessionReadFailure("api-summary", error);
      });
    }
    try {
      return await entry.analysis;
    } catch {
      return null; // unreadable session: skipped, like the CLI list does
    }
  }

  async function fileVersion(file: SessionFile, repoStamp: string): Promise<FileVersion | null> {
    let { mtimeMs, size } = file;
    if (size === undefined) {
      try {
        ({ mtimeMs, size } = await stat(file.path));
      } catch {
        return null;
      }
    }
    const sub = await subagentStamp(file.path);
    const version = `${file.path}:${mtimeMs}:${size}${sub === "" ? "" : `:${sub}`}`;
    const key = `${mtimeMs}:${size}:${sub}:${repoStamp}\0${file.worktree ?? ""}\0${file.archived === true}`;
    return { ...file, mtimeMs, size, version, key };
  }

  /** Every ETag carries the project stamp because inheritance depends on every selected session. */
  async function projectPoll(request: number): Promise<ProjectPoll> {
    const discovered = await discover();
    const rootDirs = [...new Set([opts.dir, ...roots.map((r) => r.dir), ...discovered.map((f) => f.root ?? opts.dir)])].sort();
    const repoStamps = new Map<string, string>();
    for (const root of rootDirs) repoStamps.set(root, await repoScriptsStamp(root));
    const files: FileVersion[] = [];
    for (const file of discovered) {
      const versioned = await fileVersion(file, repoStamps.get(file.root ?? opts.dir)!);
      if (versioned) files.push(versioned);
    }
    const metadata = [
      ...files.map((f) => JSON.stringify([f.version, f.root ?? opts.dir, f.worktree, f.archived === true])),
      ...repoStamps.values(),
    ].join("\0");
    let current = true;
    if (request < acceptedRequest) {
      // A newer poll may finish first. Sharing is safe only while every selected file's lifetime is continuous.
      current = metadata === acceptedMetadata && files.every((file) => request > selections.get(file.path)!.selectedAfter);
    } else {
      if (metadata !== acceptedMetadata) acceptSelection(files, metadata);
      acceptedRequest = request;
    }
    const versioned = files.map((file): PollFile => ({
      ...file,
      lifetime: current ? selections.get(file.path)!.lifetime : `${serverId}:stale:${request}`,
    }));
    const stamp = `${metadata}\0${versioned.map((file) => file.lifetime).join("\0")}`;
    return { files: versioned, stamp, generation: current ? generation : undefined };
  }

  function acceptSelection(files: readonly FileVersion[], metadata: string): void {
    const selected = new Set(files.map((file) => file.path));
    for (const [path, selection] of selections) {
      if (!selected.has(path)) {
        selections.delete(path);
        summaryCache.delete(path);
        // Clear carried titles and queued jobs when the selected file leaves discovery.
        if (selection.hasTitles) opts.llm?.enqueue(selection.id, `retired:${selection.lifetime}`, [], async () => null);
      }
    }
    for (const file of files) {
      const previous = selections.get(file.path);
      // Initial tags agree across cold servers. Later arrivals get a distinct identity without tombstones.
      const lifetime = previous?.lifetime ?? (acceptedRequest === 0 ? "0" : `${serverId}:${++nextLifetime}`);
      selections.set(file.path, {
        id: file.id,
        lifetime,
        selectedAfter: previous?.selectedAfter ?? acceptedRequest,
        key: file.key,
        hasTitles: previous?.hasTitles ?? false,
      });
    }
    acceptedMetadata = metadata;
    generation = Symbol();
    allAnalysesCache = null;
  }

  /** Each superseded request can finish independently of cache publication. */
  function allAnalyses(poll: ProjectPoll): Promise<SessionAnalysis[]> {
    const current = poll.generation === generation;
    if (current && allAnalysesCache) return allAnalysesCache;
    let complete = true;
    const result = (async () => {
      const sessions: SessionAnalysis[] = [];
      for (const f of poll.files) {
        const a = await analysisFor(f, poll.generation); // sequential on purpose
        if (a) sessions.push(a);
        else complete = false;
      }
      return markInherited(sessions);
    })();
    if (current) {
      allAnalysesCache = result;
      const discard = () => {
        if (allAnalysesCache === result) allAnalysesCache = null;
      };
      // A file can disappear after discovery. Return the readable sessions, then allow the next poll to retry.
      void result.then(() => { if (!complete) discard(); }, discard);
    }
    return result;
  }

  /**
   * Sends a 200 with `etag`, or a 304 when `If-None-Match` matches (`*` too: the caller has produced the body,
   * so the resource exists).
   */
  function reply(req: IncomingMessage, res: ServerResponse, etag: string, body: unknown): void {
    if (ifNoneMatch(req.headers["if-none-match"], etag)) sendNotModified(res, etag);
    else sendJson(req, res, 200, body, etag);
  }

  /**
   * Early 304 before any analysis: only for a concrete tag (it was issued for this very resource and file state).
   * `*` is deliberately not handled here; it needs proof that the resource exists.
   */
  function notModifiedEarly(req: IncomingMessage, res: ServerResponse, etag: string): boolean {
    if (!ifNoneMatch(req.headers["if-none-match"], etag, false)) return false;
    sendNotModified(res, etag);
    return true;
  }

  /** `/prompts/:index` and `/prompts/:index/diff?path=`. `path` is only ever compared with the prompt's own file list. */
  async function promptRoute(
    req: IncomingMessage,
    res: ServerResponse,
    file: PollFile | undefined,
    stamp: string,
    rawIndex: string,
    isDiff: boolean,
  ): Promise<boolean> {
    if (!INDEX_RE.test(rawIndex)) {
      sendJson(req, res, 400, { error: "bad request" });
      return true;
    }
    const index = Number(rawIndex);
    let wanted: string | undefined;
    if (isDiff) {
      const p = pathParam(req.url ?? "");
      if (!p.ok) {
        sendJson(req, res, 400, { error: "bad request" });
        return true;
      }
      wanted = p.value;
    }
    const etag = file ? etagFor(`${isDiff ? "diff" : "prompt"}\0${file.id}\0${stamp}\0${index}\0${wanted ?? ""}`) : null;
    if (file && etag && notModifiedEarly(req, res, etag)) return true;
    const d = file ? await detailFor(file) : null;
    const prompt = d?.analysis.prompts[index];
    if (!d || !prompt) return false;
    if (wanted === undefined) {
      const detail = d.details[index];
      if (!detail) return false;
      reply(req, res, etag!, detail);
      return true;
    }
    const known = prompt.files.find((f) => f.path.replaceAll("\\", "/") === wanted);
    const diff = known ? d.analyzer.diffFor(index, known.path) : null;
    if (!diff) return false;
    reply(req, res, etag!, diff);
    return true;
  }

  // Import maps: body cached under the fingerprint that doubles as the ETag source (plan M6).
  const mapCache = new Map<string, { key: string; body: unknown }>();
  // Play responses: body cached under per-prompt map key + "\0play" (plan B3).
  const playCache = new Map<string, { key: string; body: unknown }>();
  const MAP_CACHE_MAX = 32;

  /** `?prompt=N` of the map route: absent -> null, malformed or repeated -> "bad". */
  function promptQuery(rawUrl: string): number | null | "bad" {
    const q = rawUrl.split("#", 1)[0]!.split("?").slice(1).join("?");
    let found: string | undefined;
    for (const part of q.split("&")) {
      if (part === "") continue;
      const eq = part.indexOf("=");
      if ((eq < 0 ? part : part.slice(0, eq)) !== "prompt") continue;
      if (found !== undefined || eq < 0) return "bad";
      found = part.slice(eq + 1);
    }
    if (found === undefined) return null;
    return INDEX_RE.test(found) ? Number(found) : "bad";
  }

  async function mapRoute(
    req: IncomingMessage,
    res: ServerResponse,
    file: PollFile | undefined,
    poll: ProjectPoll,
  ): Promise<boolean> {
    const prompt = promptQuery(req.url ?? "");
    if (prompt === "bad") {
      sendJson(req, res, 400, { error: "bad request" });
      return true;
    }
    if (!file) return false;
    const analysis = (await allAnalyses(poll)).find((x) => x.sessionId === file.id);
    if (!analysis) return false;
    if (prompt !== null) {
      const p = analysis.prompts[prompt];
      if (!p || p.inheritedFrom !== undefined) return false;
    }
    const plan = await planImportMap(file.root ?? opts.dir, analysis, prompt, opts.mapCaps, async () => {
      const d = await detailFor(file);
      if (!d) return null;
      return {
        diffFor: (idx: number, path: string) => d.analyzer.diffFor(idx, path),
        steps: prompt !== null ? d.details[prompt]?.steps ?? null : null,
      };
    });
    const key = `${poll.stamp}\0${prompt ?? "s"}\0${plan.fingerprint}`;
    const etag = etagFor(`map\0${file.id}\0${key}`);
    if (notModifiedEarly(req, res, etag)) return true;
    const slot = `${file.id}\0${prompt ?? "s"}`;
    let hit = mapCache.get(slot);
    if (!hit || hit.key !== key) {
      hit = { key, body: await plan.build() };
      mapCache.delete(slot);
      mapCache.set(slot, hit);
      while (mapCache.size > MAP_CACHE_MAX) mapCache.delete(mapCache.keys().next().value!);
    }
    reply(req, res, etag, hit.body);
    return true;
  }

  async function playRoute(
    req: IncomingMessage,
    res: ServerResponse,
    file: PollFile | undefined,
    poll: ProjectPoll,
    rawIndex: string,
  ): Promise<boolean> {
    if (!INDEX_RE.test(rawIndex)) {
      sendJson(req, res, 400, { error: "bad request" });
      return true;
    }
    const index = Number(rawIndex);
    if (!file) return false;
    const analysis = (await allAnalyses(poll)).find((x) => x.sessionId === file.id);
    if (!analysis) return false;
    const prompt = analysis.prompts[index];
    if (!prompt) return false;
    if (prompt.inheritedFrom !== undefined) return false;

    let detailPromise: Promise<DetailEntry | null> | undefined;
    const detail = (): Promise<DetailEntry | null> => (detailPromise ??= detailFor(file));
    const plan = await planImportMap(file.root ?? opts.dir, analysis, index, opts.mapCaps, async () => {
      const d = await detail();
      const promptDetail = d?.details[index];
      if (!d || !promptDetail) return null;
      return {
        diffFor: (idx: number, path: string) => d.analyzer.diffFor(idx, path),
        steps: promptDetail.steps,
      };
    });
    const mapKey = `${poll.stamp}\0${index}\0${plan.fingerprint}`;
    const playKey = `${mapKey}\0play`;
    const etag = etagFor(`play\0${file.id}\0${playKey}`);
    if (notModifiedEarly(req, res, etag)) return true;

    const slot = `${file.id}\0${index}`;
    let hit = playCache.get(slot);
    if (!hit || hit.key !== playKey) {
      const d = await detail();
      const promptDetail = d?.details[index];
      if (!d || !promptDetail) return false;
      let mapHit = mapCache.get(slot);
      if (!mapHit || mapHit.key !== mapKey) {
        mapHit = { key: mapKey, body: await plan.build() };
        mapCache.delete(slot);
        mapCache.set(slot, mapHit);
        while (mapCache.size > MAP_CACHE_MAX) mapCache.delete(mapCache.keys().next().value!);
      }
      const mapBody = mapHit.body as ImportMapResponse;

      const rootDir = file.root ?? opts.dir;
      let root: string;
      try {
        root = realpathSync(rootDir);
      } catch {
        root = rootDir;
      }

      const mappedSteps = promptDetail.steps.map((s) => ({
        ...s,
        // Files outside --dir (scratch notes, briefs) are not part of the change shown on the map.
        files: s.files.map((p) => toRepoRelative(p, [rootDir, root])).filter((p): p is string => p !== null),
      }));

      const diffsCallback = (path: string) => {
        const known = prompt.files.find((f) => f.path === path || toRepoRelative(f.path, [rootDir, root]) === path);
        return known ? d.analyzer.diffFor(index, known.path) : d.analyzer.diffFor(index, path);
      };

      const { beats, truncated } = buildBeats({
        steps: mappedSteps,
        diffs: diffsCallback,
        map: mapBody,
      });

      const body: PlayResponse = {
        sessionId: file.id,
        prompt: index,
        beats,
        truncated: truncated || Boolean(promptDetail.truncated),
      };
      hit = { key: playKey, body };
      playCache.delete(slot);
      playCache.set(slot, hit);
      while (playCache.size > MAP_CACHE_MAX) playCache.delete(playCache.keys().next().value!);
    }
    reply(req, res, etag, hit.body);
    return true;
  }

  async function gitRoute(
    req: IncomingMessage,
    res: ServerResponse,
    file: PollFile | undefined,
    poll: ProjectPoll,
  ): Promise<boolean> {
    if (!file) return false;
    const analysis = (await allAnalyses(poll)).find((x) => x.sessionId === file.id);
    if (!analysis) return false;
    const sessionFiles = [...new Set(analysis.prompts.filter((p) => p.inheritedFrom === undefined).flatMap((p) => p.files.map((f) => f.path)))];
    const result = await gitCrosscheck({ dir: file.root ?? opts.dir, branch: analysis.branch, startedAt: analysis.startedAt, endedAtMs: file.mtimeMs, sessionFiles });
    const body: GitCrosscheckResponse = { sessionId: file.id, ...result };
    reply(req, res, etagFor(`git\0${file.id}\0${JSON.stringify(body)}`), body);
    return true;
  }

  // The titler may retain this loader after the response. It only captures the selected file and its options.
  function titleLoader(file: PollFile, redactOpts: RedactOptions) {
    const selected = () => {
      const current = selections.get(file.path);
      return current?.lifetime === file.lifetime && current.key === file.key;
    };
    return async (index: number) => {
      if (!selected()) return null;
      const d = await detailFor(file);
      const prompt = d?.analysis.prompts[index];
      if (!selected() || !d || !prompt || prompt.inheritedFrom !== undefined) return null;
      return { input: condenseForTitle(prompt, d.details[index] ?? null, redactOpts), redact: redactOpts };
    };
  }

  /**
   * `/titles` has no ETag and is never 304. Unknown ids are 404, including when titles are off.
   * Without a titler the body is `{enabled:false}` and no prompt is analysed.
   * With one, own prompts are enqueued; this handler does not build prompt details and does not wait.
   */
  async function titlesRoute(
    req: IncomingMessage,
    res: ServerResponse,
    file: PollFile | undefined,
    poll: ProjectPoll,
  ): Promise<boolean> {
    if (!file) return false;
    if (opts.llm === undefined) {
      sendJson(req, res, 200, { enabled: false, titles: {}, pending: 0, error: null });
      return true;
    }
    const analysis = (await allAnalyses(poll)).find((x) => x.sessionId === file.id);
    if (!analysis) return false;
    if (poll.generation === generation) {
      const own: number[] = [];
      for (let i = 0; i < analysis.prompts.length; i++) {
        if (analysis.prompts[i]!.inheritedFrom === undefined) own.push(i);
      }
      const rootDir = file.root ?? opts.dir;
      let repoDir: string;
      try {
        repoDir = realpathSync(rootDir);
      } catch {
        repoDir = rootDir;
      }
      const redactOpts = { ...repoDirOpts(repoDir, rootDir, opts.dir), usernames: [...osUsernames()] };
      selections.get(file.path)!.hasTitles = true;
      opts.llm.enqueue(file.id, `${file.version}\0${poll.stamp}`, own, titleLoader(file, redactOpts));
    }
    const view = opts.llm.view(file.id);
    sendJson(req, res, 200, { enabled: true, titles: view.titles, pending: view.pending, error: view.error });
    return true;
  }

  return async (req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> => {
    const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
    // Groups: 1 id, 2 prompt index, 3 /diff|/play, 4 /map, 5 /git, 6 /titles. Do not renumber 1–5.
    const match = /^\/api\/sessions(?:\/([^/]+)(?:\/prompts\/([^/]+)(\/diff|\/play)?|(\/map)|(\/git)|(\/titles))?)?$/.exec(path);
    if (!match) return false;
    try {
      const poll = await projectPoll(++nextRequest);
      const { files, stamp } = poll;
      if (match[1] === undefined) {
        const etag = etagFor(`list\0${stamp}`);
        if (notModifiedEarly(req, res, etag)) return true;
        const sessions = await allAnalyses(poll);
        reply(req, res, etag, { dir: opts.dir, sessions: sortSessions(sessions).map((x) => summarize(x, sessions)) });
        return true;
      }
      let id: string;
      try {
        id = decodeURIComponent(match[1]);
      } catch {
        return false;
      }
      // The id is only ever compared against the discovered list; it never becomes a path.
      const file = files.find((f) => f.id === id);
      if (match[4] !== undefined) return await mapRoute(req, res, file, poll);
      if (match[5] !== undefined) return await gitRoute(req, res, file, poll);
      if (match[6] !== undefined) return await titlesRoute(req, res, file, poll);
      // Group 3 only ever participates together with group 2, the prompt index.
      if (match[3] === "/play") return await playRoute(req, res, file, poll, match[2]!);
      if (match[2] !== undefined) {
        return await promptRoute(req, res, file, stamp, match[2], match[3] === "/diff");
      }
      if (!file) return false;
      const etag = etagFor(`session\0${file.id}\0${stamp}`);
      if (notModifiedEarly(req, res, etag)) return true;
      const analysis = (await allAnalyses(poll)).find((x) => x.sessionId === file.id);
      if (!analysis) return false;
      reply(req, res, etag, analysis);
      return true;
    } catch (error) {
      logInternalError(routeTemplate(match), error);
      if (res.headersSent) {
        res.destroy();
        return true;
      }
      sendJson(req, res, 500, { error: "internal error" });
      return true;
    }
  };
}
