import { existsSync, lstatSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { SessionFile, SessionRoot } from "@lgtm/core/node";
import {
  archiveSessions,
  defaultArchiveRoot,
  defaultProjectsDir,
  discoverRootSessions,
  sessionRoots,
} from "@lgtm/core/node";
import { markInherited } from "@lgtm/core";
import type { Analysis } from "@lgtm/core";
import { osUsernames, runExport } from "./export.js";
import { formatText, redactAnalysis, sortSessions } from "./format.js";
import { formatSummary } from "./summary.js";
import { createTitler, defaultTitleCacheDir, parseLlmUrl, resolveTitleCacheDir, type TitlerOptions } from "./llm.js";
import { createLauncher, openBrowser, type Launcher } from "./open.js";
import { isInside, realResolve, repoDirOpts } from "./paths.js";
import { startServer } from "./server.js";
import { analyzeSessions } from "./sessions.js";

declare const __LGTM_VERSION__: string;

const VERSION = __LGTM_VERSION__;

/** Error text when the archive dir would overlap a repository checkout or the Claude Code projects dir; else null. */
function unsafeArchiveDir(archiveDir: string, projectsDir: string, repoDirs: readonly string[]): string | null {
  try {
    const arch = realResolve(archiveDir);
    if (isInside(arch, realResolve(projectsDir))) return `archive dir ${archiveDir} is inside the Claude Code projects dir ${projectsDir}`;
    for (const d of repoDirs) {
      if (isInside(arch, realResolve(d))) return `archive dir ${archiveDir} is inside the repository ${d}`;
    }
  } catch (err) {
    return `cannot check archive dir ${archiveDir} (${(err as NodeJS.ErrnoException).code ?? "error"}); refusing it`;
  }
  return null;
}

const HELP = `lgtm-review ${VERSION}

Usage: lgtm-review [mode] [options]

Without a mode flag, starts a local web UI on 127.0.0.1 and prints its URL.
--llm-url and --llm-model are server mode only (both or neither): http on the loopback interface, no default model.

Modes:
  --list                 print the sessions in the terminal instead of starting the UI
  --json                 print the analysis as JSON (implies --list)
  --summary              print a markdown review summary of one session (for a PR description)
  --export <id-prefix>   write one session as a self-contained HTML file (no JavaScript, secrets redacted best-effort)
  --archive              mirror this repo's Claude Code session logs to the local archive

Selection:
  --dir <path>           repository to inspect (default: current directory)
  --projects-dir <path>  Claude Code projects dir (default: ~/.claude/projects)
  --archive-dir <path>   local archive root (default: $LGTM_REVIEW_ARCHIVE or ~/.lgtm-review/archive)
  --session <id-prefix>  session for --summary (default: the newest)
  --no-worktrees         only the sessions of --dir, not of the repository's other git worktrees

Export:
  --out <file>           with --export: output file (default: lgtm-review-<first 8 chars of the id>.html)
  --force                with --export: overwrite an existing output file
  --no-diffs             with --export: leave the file diffs out
  --no-titles            with --summary or --export: leave prompt titles out ("Prompt N")

Server:
  --no-open              do not open the browser
  --port <n>             port for the UI (default: a free port)

Local titles:
  --llm-url <url>        local model server (http, loopback only: 127.0.0.0/8, ::1 or localhost); needs --llm-model
  --llm-model <name>     model name on that server (no default)
  --llm-cache-dir <dir>  title cache (default: ~/.lgtm-review/cache/titles); only with --llm-url

Other:
  --raw                  print log text unredacted (only with --list or --json)
  --version              print the version
  --help                 print this help
`;

async function serve(
  dir: string,
  projectsDir: string,
  roots: SessionRoot[],
  port: number,
  noOpen: boolean,
  llm?: TitlerOptions,
): Promise<number> {
  const webRoot = join(dirname(fileURLToPath(import.meta.url)), "web");
  const titler = llm === undefined ? undefined : createTitler(llm);
  let running;
  try {
    // Without a local archive (null) the option is left out instead of being set to `undefined`.
    const archiveDir = roots[0]!.archiveDir;
    running = await startServer({
      dir,
      projectsDir,
      ...(archiveDir !== null ? { archiveDir } : {}),
      roots,
      webRoot,
      port,
      ...(titler !== undefined ? { llm: titler } : {}),
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EADDRINUSE") console.error(`lgtm-review: port ${port} is already in use`);
    else console.error(`lgtm-review: cannot start server: ${err instanceof Error ? err.message : err}`);
    return 1;
  }
  process.stdout.write(`${running.url}\n`);
  console.error("lgtm-review: serving on 127.0.0.1 only; press Ctrl+C to stop");
  if (llm !== undefined) {
    console.error(`LLM titles: condensed, redacted prompt actions go to ${llm.endpoint.href} (model ${llm.model}); cache ${llm.cacheDir ?? "disabled"}`);
  }
  let launcher: Launcher | undefined;
  let timer: NodeJS.Timeout | undefined;
  const cleanup = () => {
    if (timer) clearTimeout(timer);
    launcher?.cleanup();
    launcher = undefined;
  };
  process.once("exit", cleanup);
  if (!noOpen) {
    try {
      launcher = createLauncher(running.url);
      timer = setTimeout(cleanup, 60_000);
      timer.unref();
      if (!openBrowser(launcher.fileUrl)) cleanup();
    } catch {
      cleanup();
    }
  }
  return new Promise<number>((done) => {
    const stop = () => {
      cleanup();
      void Promise.all([running.close(), titler?.stop() ?? Promise.resolve()]).then(() => done(0));
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

/** `--summary`: markdown for one session (the one matching the id prefix, else the newest) on stdout. */
async function summary(dir: string, files: SessionFile[], prefix: string | undefined, titles: boolean): Promise<number> {
  let pool = files;
  if (prefix !== undefined) {
    pool = files.filter((f) => f.id.startsWith(prefix));
    if (pool.length === 0) {
      console.error(`lgtm-review: no session id starts with "${prefix}"`);
      return 1;
    }
    if (pool.length > 1) {
      console.error(`lgtm-review: "${prefix}" matches ${pool.length} sessions (${pool.slice(0, 5).map((f) => f.id.slice(0, 12)).join(", ")}${pool.length > 5 ? ", …" : ""}); use a longer prefix`);
      return 1;
    }
  }
  const rootOf = new Map<string, string>(files.map((f) => [f.id, f.root ?? dir]));
  const sessions = await analyzeSessions(files, dir, (f, err) => {
    if (pool.includes(f)) {
      console.error(`warning: ${f.id}.jsonl: unreadable (${err instanceof Error ? err.message : "error"})`);
    }
  });
  // Inheritance depends on all sessions of the project, so all are analysed and only then narrowed to the prefix.
  const wanted = new Set(pool.map((f) => f.id));
  const chosen = sortSessions(markInherited(sessions).filter((x) => wanted.has(x.sessionId)))[0];
  if (!chosen) {
    console.error("lgtm-review: no readable session");
    return 1;
  }
  process.stdout.write(formatSummary(chosen, { titles, root: rootOf.get(chosen.sessionId) ?? dir }));
  return 0;
}

export type CliValues = {
  dir?: string;
  "projects-dir"?: string;
  "archive-dir"?: string;
  archive?: boolean;
  json?: boolean;
  list?: boolean;
  raw?: boolean;
  summary?: boolean;
  session?: string;
  "no-titles"?: boolean;
  export?: string;
  out?: string;
  force?: boolean;
  "no-diffs"?: boolean;
  "no-open"?: boolean;
  "no-worktrees"?: boolean;
  port?: string;
  "llm-url"?: string;
  "llm-model"?: string;
  "llm-cache-dir"?: string;
  version?: boolean;
  help?: boolean;
};

export type ParsedCli =
  | { exitCode: number }
  | { values: CliValues; port: number; llmEndpoint?: URL };

export function parseCli(argv: string[] = process.argv.slice(2)): ParsedCli {
  let values: CliValues;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        dir: { type: "string" },
        "projects-dir": { type: "string" },
        "archive-dir": { type: "string" },
        archive: { type: "boolean" },
        json: { type: "boolean" },
        list: { type: "boolean" },
        raw: { type: "boolean" },
        summary: { type: "boolean" },
        session: { type: "string" },
        "no-titles": { type: "boolean" },
        export: { type: "string" },
        out: { type: "string" },
        force: { type: "boolean" },
        "no-diffs": { type: "boolean" },
        "no-open": { type: "boolean" },
        "no-worktrees": { type: "boolean" },
        port: { type: "string" },
        "llm-url": { type: "string" },
        "llm-model": { type: "string" },
        "llm-cache-dir": { type: "string" },
        version: { type: "boolean" },
        help: { type: "boolean" },
      },
      strict: true,
    }));
  } catch (err) {
    console.error(`lgtm-review: ${err instanceof Error ? err.message : err}\n\n${HELP}`);
    return { exitCode: 1 };
  }
  if (values.version) {
    console.log(`lgtm-review ${VERSION}`);
    return { exitCode: 0 };
  }
  if (values.help) {
    console.log(HELP);
    return { exitCode: 0 };
  }

  if (values["archive-dir"] === "") {
    console.error("lgtm-review: --archive-dir needs a directory path");
    return { exitCode: 1 };
  }

  let port = 0;
  if (values.port !== undefined) {
    port = /^\d{1,5}$/.test(values.port) ? Number(values.port) : NaN;
    if (!(port >= 0 && port <= 65535)) {
      console.error(`lgtm-review: invalid --port "${values.port}" (expected 0-65535)`);
      return { exitCode: 1 };
    }
  }

  const archiving = values.archive === true;
  if (
    archiving &&
    (values.list ||
      values.json ||
      values.summary ||
      values.export !== undefined ||
      values.session !== undefined ||
      values.out !== undefined ||
      values.force ||
      values["no-diffs"] ||
      values["no-titles"] ||
      values.port !== undefined ||
      values["no-open"])
  ) {
    console.error(
      "lgtm-review: --archive cannot be combined with --list, --json, --summary, --export, --session, --out, --force, --no-diffs, --no-titles, --port or --no-open",
    );
    return { exitCode: 1 };
  }

  const exporting = values.export !== undefined;
  if (exporting && (values.list || values.json || values.summary || values.session !== undefined)) {
    console.error("lgtm-review: --export cannot be combined with --list, --json, --summary or --session");
    return { exitCode: 1 };
  }
  if (!exporting && (values.out !== undefined || values.force || values["no-diffs"])) {
    console.error("lgtm-review: --out, --force and --no-diffs only work with --export");
    return { exitCode: 1 };
  }
  if (exporting && !/^[A-Za-z0-9_-]+$/.test(values.export!)) {
    console.error(`lgtm-review: invalid --export "${values.export}" (expected the start of a session id)`);
    return { exitCode: 1 };
  }
  if (exporting && values.out === "") {
    console.error("lgtm-review: --out needs a file name");
    return { exitCode: 1 };
  }
  if (values.summary && (values.list || values.json)) {
    console.error("lgtm-review: --summary cannot be combined with --list or --json");
    return { exitCode: 1 };
  }
  if (!values.summary && !exporting && (values.session !== undefined || values["no-titles"])) {
    console.error("lgtm-review: --session and --no-titles only work with --summary (--no-titles also with --export)");
    return { exitCode: 1 };
  }
  if (values.session !== undefined && !/^[A-Za-z0-9_-]+$/.test(values.session)) {
    console.error(`lgtm-review: invalid --session "${values.session}" (expected the start of a session id)`);
    return { exitCode: 1 };
  }
  if (values.raw && ((!values.list && !values.json) || values.summary || exporting)) {
    console.error("lgtm-review: --raw only works with --list or --json");
    return { exitCode: 1 };
  }

  const llmUrl = values["llm-url"];
  const llmModel = values["llm-model"];
  const llmCacheFlag = values["llm-cache-dir"];
  if (llmCacheFlag !== undefined && llmUrl === undefined) {
    console.error("lgtm-review: --llm-cache-dir only works with --llm-url");
    return { exitCode: 1 };
  }
  if ((llmUrl === undefined) !== (llmModel === undefined)) {
    console.error("lgtm-review: --llm-url and --llm-model must be given together");
    return { exitCode: 1 };
  }
  if (llmModel !== undefined && (llmModel.trim() === "" || /[\r\n]/.test(llmModel))) {
    console.error("lgtm-review: --llm-model needs a model name");
    return { exitCode: 1 };
  }
  if (llmCacheFlag === "") {
    console.error("lgtm-review: --llm-cache-dir needs a directory path");
    return { exitCode: 1 };
  }
  if (llmUrl !== undefined && (values.list || values.json || values.summary || exporting || archiving)) {
    console.error("lgtm-review: --llm-url cannot be combined with --list, --json, --summary, --export or --archive");
    return { exitCode: 1 };
  }

  let llmEndpoint: URL | undefined;
  if (llmUrl !== undefined) {
    const parsed = parseLlmUrl(llmUrl);
    if (parsed instanceof Error) {
      console.error(`lgtm-review: ${parsed.message}`);
      return { exitCode: 1 };
    }
    llmEndpoint = parsed;
  }

  return llmEndpoint === undefined ? { values, port } : { values, port, llmEndpoint };
}

function protectedRepoDirs(roots: readonly SessionRoot[]): { dirs: string[]; error?: string } {
  const dirs = roots.map((r) => r.dir);
  const first = dirs[0];
  if (first === undefined) return { dirs };

  try {
    let dir = realResolve(first);
    for (;;) {
      // The marker's location identifies the physical checkout, even when its Git metadata is elsewhere.
      const marker = lstatSync(join(dir, ".git"), { throwIfNoEntry: false });
      if (marker !== undefined) {
        if (!marker.isDirectory() && !marker.isFile() && !marker.isSymbolicLink()) {
          throw new Error("unexpected .git entry type");
        }
        if (!dirs.includes(dir)) dirs.push(dir);
        break;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return { dirs };
  } catch (err) {
    const reason = err instanceof Error ? (err as NodeJS.ErrnoException).code ?? err.message : "error";
    return { dirs, error: `cannot check checkout boundary for ${first} (${reason})` };
  }
}

export async function runArchive(roots: readonly SessionRoot[], projectsDir: string): Promise<number> {
  const { dirs, error } = protectedRepoDirs(roots);
  if (error !== undefined) {
    console.error(`lgtm-review: ${error}; refusing archive`);
    return 1;
  }
  for (const root of roots) {
    const bad = unsafeArchiveDir(root.archiveDir!, projectsDir, dirs);
    if (bad !== null) {
      console.error(`lgtm-review: ${bad}; choose another --archive-dir`);
      return 1;
    }
  }
  const lines: { text: string; label: string }[] = [];
  for (const [i, root] of roots.entries()) {
    if (i > 0 && !existsSync(root.projectDir)) continue;
    let res;
    try {
      res = await archiveSessions(root.projectDir, root.archiveDir!);
    } catch (err) {
      if (i === 0) {
        console.error(`lgtm-review: cannot read ${root.projectDir}: ${err instanceof Error ? err.message : err}`);
        return 1;
      }
      console.error(`warning: ${root.projectDir}: cannot archive (${err instanceof Error ? err.message : err})`);
      continue;
    }
    const mb = (res.bytes / (1024 * 1024)).toFixed(1);
    for (const w of res.warnings) console.error(`warning: ${w}`);
    lines.push({ text: `archived ${res.copied} new or updated, ${res.unchanged} unchanged (${mb} MB) -> ${root.archiveDir}`, label: root.worktree });
  }
  for (const l of lines) console.log(lines.length > 1 ? `[worktree ${l.label}] ${l.text}` : l.text);
  return 0;
}

/** The repository directory as shown in `--json` without `--raw`: `<repo>`. */
const REPO_PLACEHOLDER = "<repo>";

/** `--dir` is missing when it is absent or a path under a regular file. An existing file is not missing. */
function dirIsMissing(dir: string): boolean {
  try {
    statSync(dir);
    return false;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

/** The caller prints `warnings` when it uses the result: the other modes read the directory again and report for themselves. */
async function loadRootSessions(
  roots: readonly SessionRoot[],
  projectDir: string,
): Promise<{ files: SessionFile[]; warnings: string[] } | { exitCode: number }> {
  const warnings: string[] = [];
  let files: SessionFile[];
  try {
    files = await discoverRootSessions(roots, warnings);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") files = [];
    else {
      console.error(`lgtm-review: cannot read ${projectDir}: ${err instanceof Error ? err.message : err}`);
      return { exitCode: 1 };
    }
  }
  return { files, warnings };
}

function printEmptySessions(dir: string, json: boolean, raw: boolean): void {
  if (json) console.log(JSON.stringify({ dir: raw === true ? dir : REPO_PLACEHOLDER, sessions: [] } satisfies Analysis, null, 2));
  else console.log(`No Claude Code sessions found for ${dir}`);
}

export async function runListOrJson(
  dir: string,
  files: SessionFile[],
  json: boolean,
  raw: boolean,
): Promise<number> {
  const analysed = await analyzeSessions(files, dir, (f, err) => {
    console.error(`warning: ${f.id}.jsonl: unreadable (${err instanceof Error ? err.message : "error"})`);
  });
  const rootOf = new Map<string, string>(files.map((f) => [f.id, f.root ?? dir]));
  const sessions = markInherited(analysed);
  if (json) {
    const sorted = sortSessions(sessions);
    const analysis: Analysis = { dir, sessions: sorted };
    const output = raw
      ? analysis
      : { ...redactAnalysis(analysis, { usernames: osUsernames(), ...repoDirOpts(dir) }, rootOf), dir: REPO_PLACEHOLDER };
    console.log(JSON.stringify(output, null, 2));
  } else {
    const color = process.stdout.isTTY === true && !process.env.NO_COLOR;
    console.log(formatText(sessions, { color, dir, raw }));
  }
  return 0;
}

async function main(): Promise<number> {
  const parsed = parseCli();
  if ("exitCode" in parsed) return parsed.exitCode;
  const { values, port, llmEndpoint } = parsed;

  const dir = resolve(values.dir ?? process.cwd());
  const projectsDir = values["projects-dir"] ?? defaultProjectsDir();
  const archiveRoot = values["archive-dir"] ?? defaultArchiveRoot(process.env);
  const roots = await sessionRoots(dir, projectsDir, archiveRoot, { worktrees: values["no-worktrees"] !== true });
  const projectDir = roots[0]!.projectDir;
  const archiveDir = roots[0]!.archiveDir!;

  let loaded: Awaited<ReturnType<typeof loadRootSessions>> | undefined;
  if (dirIsMissing(dir)) {
    loaded = await loadRootSessions(roots, projectDir);
    if ("exitCode" in loaded) return loaded.exitCode;
    if (loaded.files.length === 0) {
      for (const w of loaded.warnings) console.error(`warning: ${w}`);
      console.error(`lgtm-review: directory does not exist: ${dir}`);
      if (values.list || values.json) {
        printEmptySessions(dir, values.json === true, values.raw === true);
        return 0;
      }
      if (values.summary || values.export !== undefined) {
        console.error(`lgtm-review: no Claude Code sessions found for ${dir}`);
      }
      return 1;
    }
  }

  let llm: TitlerOptions | undefined;
  if (llmEndpoint !== undefined) {
    const { dirs, error } = protectedRepoDirs(roots);
    const resolved = error === undefined
      ? resolveTitleCacheDir(values["llm-cache-dir"] ?? defaultTitleCacheDir(), projectsDir, archiveRoot, dirs)
      : { error };
    if ("error" in resolved) {
      console.error(`warning: ${resolved.error}; title cache disabled`);
    }
    llm = {
      endpoint: llmEndpoint,
      model: values["llm-model"]!,
      cacheDir: "dir" in resolved ? resolved.dir : null,
      forbiddenDirs: [...dirs, projectsDir, archiveRoot],
    };
  }

  if (values.archive) return runArchive(roots, projectsDir);

  if (values.export !== undefined) {
    return runExport({
      dir,
      projectsDir,
      archiveDir,
      roots,
      prefix: values.export,
      ...(values.out !== undefined ? { out: values.out } : {}),
      force: values.force === true,
      diffs: values["no-diffs"] !== true,
      titles: values["no-titles"] !== true,
    });
  }

  if (!values.list && !values.json && !values.summary) {
    return serve(dir, projectsDir, roots, port, values["no-open"] === true, llm);
  }

  loaded ??= await loadRootSessions(roots, projectDir);
  if ("exitCode" in loaded) return loaded.exitCode;
  const { files } = loaded;
  for (const w of loaded.warnings) console.error(`warning: ${w}`);

  if (files.length === 0) {
    if (values.summary) {
      console.error(`lgtm-review: no Claude Code sessions found for ${dir}`);
      return 1;
    }
    printEmptySessions(dir, values.json === true, values.raw === true);
    if (!values.json) {
      console.log(`Searched: ${projectDir}`);
      if (roots.length > 1) console.log("The repository's other worktrees were searched too.");
      console.log("Run Claude Code in this repository, or pass --dir or --projects-dir.");
    }
    return 0;
  }

  if (values.summary) return summary(dir, files, values.session, values["no-titles"] !== true);

  return runListOrJson(dir, files, values.json === true, values.raw === true);
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(`lgtm-review: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  },
);
