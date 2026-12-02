import { cutForDisplay } from "./redact.js";
import { checkArithmeticOpener, splitSegments, stripHeredocs, type Segment } from "./check-patterns-segments.js";

/**
 * Detection of "check" commands (tests, linters, type checks, builds) in Bash command strings.
 * Pure string logic, best effort, never throws. The pattern list is a constant on purpose
 * (no config file in this slice).
 */

export interface RepoScripts {
  /** Names of root package.json scripts that count as checks (the loader filters them). */
  packageScripts: string[];
  /** Root Makefile targets that count as checks. */
  makeTargets: string[];
  /** Repo-relative script paths that count as checks, e.g. "scripts/check.sh". */
  scriptFiles: string[];
}

export interface CommandClass {
  isCheck: boolean;
  /** Normalized text of the check segment(s), at most ~120 characters. Empty when not a check. */
  label: string;
  /** The exit code of the whole command may not reflect the check (pipe, `|| true`, `; more`). */
  unreliable: boolean;
  /**
   * A command after the check segment may have reverted the edits under test
   * (`...; git checkout|restore|stash ...`), so a pass proves little about the edited tree.
   */
  mutationProbe: boolean;
}

const NOT_CHECK: CommandClass = { isCheck: false, label: "", unreliable: false, mutationProbe: false };

const CHECK_SCRIPT_NAMES = new Set(["test", "t", "lint", "typecheck", "check", "build", "tsc"]);
const MAKE_TARGETS = new Set(["test", "check", "lint", "build"]);
const JUST_RECIPES = new Set(["test", "check", "lint"]);
/** Check tools that package managers run directly (`pnpm vitest`, `yarn eslint`, `bun tsc`). */
export const PM_CHECK_BINS = new Set(["tsc", "vitest", "jest", "eslint", "pytest", "py.test", "mypy", "ruff", "flake8", "golangci-lint", "biome", "bats", "shellcheck", "hadolint", "mocha"]);
/** Tools that package managers run only with a subcommand (`pnpm playwright test`, `yarn cypress run`; not `install` or `open`). */
export const PM_SUBCOMMAND_BINS = new Set(["playwright", "cypress"]);
/** Script names that count as checks by name alone (no repo listing needed; sessions often start outside the repo). */
const SCRIPT_FILE_RE = /(^|\/)(check|test|lint|ci|verify|validate|gate|mutation|smoke)[^/\s]*\.sh$/;
const LABEL_MAX = 80;
const LABEL_TOTAL_MAX = 120;

// Options that take a value, per package manager (needed to find the subcommand).
export const PM_VALUE_OPTS: Record<string, Set<string>> = {
  pnpm: new Set(["-C", "--dir", "--filter", "-F", "--workspace-dir"]),
  npm: new Set(["--prefix", "--workspace", "-w", "--cwd"]),
  yarn: new Set(["--cwd"]),
  bun: new Set(["--cwd", "--filter"]),
};

/** Options of the task runners that take a value (needed to find tasks and their scopes). */
export const TURBO_VALUE_OPTS = new Set([
  "--filter",
  "-F",
  "--concurrency",
  "--cache-dir",
  "--cache-workers",
  "--log-order",
  "--output-logs",
  "--pkg-inference-root",
  "--env-mode",
  "--framework-inference",
  "--global-deps",
  "--remote-cache-timeout",
  "--token",
  "--team",
  "--api",
]);


export interface ParsedArgs {
  pos: string[];
  vals: Map<string, string[]>;
  flags: Set<string>;
}

const SECRET_VALUE_OPTS = new Set([
  "--password",
  "--passwd",
  "--token",
  "--secret",
  "--api-key",
  "--apikey",
  "--auth",
  "--credentials",
  "--private-key",
  "--key", // cypress run --key <record key>
]);

export function parseArgs(toks: readonly string[], start: number, valueOpts: ReadonlySet<string>, stopAtPositional = false): ParsedArgs {
  const out: ParsedArgs = { pos: [], vals: new Map(), flags: new Set() };
  const put = (k: string, v: string): void => {
    const a = out.vals.get(k);
    if (a) a.push(v);
    else out.vals.set(k, [v]);
  };
  for (let i = start; i < toks.length; i++) {
    const t = toks[i] as string;
    if (t === "--") {
      out.pos.push(...toks.slice(i + 1));
      break;
    }
    if (t.startsWith("-") && t !== "-") {
      const eq = t.indexOf("=");
      if (t.startsWith("--") && eq > 0) put(t.slice(0, eq), t.slice(eq + 1));
      else if (valueOpts.has(t) || SECRET_VALUE_OPTS.has(t.toLowerCase())) {
        const v = toks[i + 1];
        if (v !== undefined) put(t, v);
        i++;
      } else out.flags.add(t);
    } else {
      out.pos.push(t);
      if (stopAtPositional) break;
    }
  }
  return out;
}

export function valsOf(a: ParsedArgs, ...names: string[]): string[] {
  return names.flatMap((n) => a.vals.get(n) ?? []);
}

export function unquote(t: string): string {
  return t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0] ? t.slice(1, -1) : t;
}

const ENV_ASSIGN = /^[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+/;
const PREFIXES: RegExp[] = [
  /^[({!]\s*/,
  /^(?:do|then|else)\s+/,
  ENV_ASSIGN,
  /^(?:time|nohup|command|exec|corepack)\s+/,
  /^nice\s+(?:-n\s*\d+\s+)?/,
  /^timeout\s+(?:(?:-k|-s|--kill-after|--signal)\s+\S+\s+|-{1,2}\S+\s+)*\d+[smhd]?\s+/,
  /^env\s+(?:-\S+\s+)*/,
  /^sudo\s+(?:-\S+\s+)*/,
  /^uv\s+run\s+(?:(?:--with|--project|--directory|--python|-p|--group|--extra)\s+\S+\s+|-{1,2}\S+\s+)*/,
  /^(?:poetry|pipenv)\s+run\s+/,
  /^(?:npx|bunx)\s+(?:-{1,2}[\w-]+\s+)*/,
  /^pnpm\s+(?:exec|dlx)\s+/,
  /^yarn\s+dlx\s+/,
  /^(?:[\w.~-]*\/)*bundle\s+exec\s+(?:--keep-file-descriptors\s+)?/,
  /^hatch\s+run\s+(?:(?:-e|--env)\s+\S+\s+|\+\S+\s+)*(?:[\w.-]+:(?=\S))?/,
];

const WORD_RE = /^(?:"[^"]*"|'[^']*'|\S+)/;

/** Reads the next shell word (quotes kept) and the rest of the string, or null at the end. */
function nextWord(s: string): { word: string; rest: string } | null {
  const m = WORD_RE.exec(s);
  if (!m) return null;
  return { word: m[0], rest: s.slice(m[0].length).trimStart() };
}

/** Options that take a separate value, per wrapper (an attached value such as `-w10` or `--wait=10` is one word). */
const WRAPPER_VALUE_OPTS: Record<string, ReadonlySet<string>> = {
  flock: new Set(["-w", "-E", "--wait", "--timeout", "--conflict-exit-code"]),
  ionice: new Set(["-c", "-n", "-p", "-P", "-u", "--class", "--classdata", "--pid", "--pgid", "--uid"]),
  setsid: new Set(),
  stdbuf: new Set(["-i", "-o", "-e", "--input", "--output", "--error"]),
};

/**
 * Strips `flock [opts] <lock> <cmd>` / `flock <lock> -c "<cmd>"`, `ionice`, `setsid` and `stdbuf`, word by word.
 * Returns the wrapped command, or null when `s` does not start with one of them.
 */
function stripWrapper(s: string): string | null {
  const head = /^(flock|ionice|setsid|stdbuf)\s+/.exec(s);
  if (!head) return null;
  const name = head[1] as string;
  const valueOpts = WRAPPER_VALUE_OPTS[name] as ReadonlySet<string>;
  let rest = s.slice(head[0].length).trimStart();
  let lockSeen = name !== "flock";
  for (let guard = 0; guard < 50; guard++) {
    const w = nextWord(rest);
    if (w === null) return null;
    if (w.word.startsWith("-") && w.word.length > 1) {
      if (name === "flock" && lockSeen && (w.word === "-c" || w.word === "--command")) {
        const cmd = nextWord(w.rest);
        return cmd === null ? null : unquote(cmd.word) + (cmd.rest === "" ? "" : " " + cmd.rest);
      }
      rest = w.rest;
      if (valueOpts.has(w.word)) {
        const v = nextWord(rest);
        if (v === null) return null;
        rest = v.rest;
      }
      continue;
    }
    if (!lockSeen) {
      lockSeen = true;
      rest = w.rest;
      continue;
    }
    return rest;
  }
  return null;
}

/** Container wrapper facts: the wrapped command runs in a container; `whole` when a workdir/project override makes its scope unknown. */
export interface ContainerInfo {
  whole: boolean;
}

const COMPOSE_GLOBAL_VALUE = new Set(["-f", "--file", "-p", "--project-name", "--profile", "--env-file", "--project-directory", "--ansi", "--parallel", "-H", "--host", "--context", "-c", "--progress"]);
const COMPOSE_GLOBAL_FLAGS = new Set(["--compatibility", "--verbose", "--no-ansi", "--all-resources"]);
const CONTAINER_VALUE_LONG: Record<"exec" | "run", ReadonlySet<string>> = {
  exec: new Set(["--env", "--user", "--workdir", "--env-file", "--detach-keys", "--index"]),
  run: new Set(["--env", "--user", "--workdir", "--env-file", "--volume", "--publish", "--name", "--label", "--cap-add", "--cap-drop", "--pull", "--detach-keys"]),
};
const CONTAINER_FLAGS_LONG = new Set(["--interactive", "--tty", "--no-TTY", "--privileged", "--rm", "--no-deps", "--build", "--service-ports", "--use-aliases", "--quiet-pull", "--remove-orphans"]);
const CONTAINER_VALUE_SHORT: Record<"exec" | "run", string> = { exec: "euw", run: "euwvpl" };
const CONTAINER_FLAGS_SHORT = "itTP";

/**
 * Strips `docker compose|docker-compose [opts] exec|run [opts] <svc>` and `docker [container] exec [opts] <ctr>`,
 * then one level of `sh|bash -c "<cmd>"` when the quoted payload is a single command (no unquoted shell operator).
 * Word by word; anything it does not know (an unknown option, `--help`, `--entrypoint`, `--dry-run`) gives null.
 */
function stripContainerWrapper(s: string): { rest: string; info: ContainerInfo } | null {
  const head = /^(?:docker-compose|docker\s+compose|docker\s+(?:container\s+)?exec)\s+/.exec(s);
  if (!head) return null;
  const compose = /compose/.test(head[0]);
  let rest = s.slice(head[0].length).trimStart();
  let whole = false;
  let mode: "exec" | "run" = "exec";
  if (compose) {
    for (let guard = 0; ; guard++) {
      if (guard > 50) return null;
      const w = nextWord(rest);
      if (w === null) return null;
      if (w.word === "exec" || w.word === "run") {
        mode = w.word;
        rest = w.rest;
        break;
      }
      const eq = w.word.indexOf("=");
      const name = w.word.startsWith("--") && eq > 0 ? w.word.slice(0, eq) : w.word;
      if (COMPOSE_GLOBAL_VALUE.has(name)) {
        if (name === "-f" || name === "--file" || name === "--project-directory") whole = true;
        rest = w.rest;
        if (name === w.word) {
          const v = nextWord(rest);
          if (v === null) return null;
          rest = v.rest;
        }
      } else if (COMPOSE_GLOBAL_FLAGS.has(w.word)) rest = w.rest;
      else return null;
    }
  }
  let serviceSeen = false;
  for (let guard = 0; guard < 50 && !serviceSeen; guard++) {
    const w = nextWord(rest);
    if (w === null) return null;
    const word = w.word;
    rest = w.rest;
    if (word === "--") continue;
    if (word === "--detach" || word.startsWith("--detach=")) return null; // a detached run exits 0 before the tests finish
    if (word.startsWith("--")) {
      const eq = word.indexOf("=");
      const name = eq > 0 ? word.slice(0, eq) : word;
      if (CONTAINER_VALUE_LONG[mode].has(name)) {
        if (name === "--workdir") whole = true;
        if (eq < 0) {
          const v = nextWord(rest);
          if (v === null) return null;
          rest = v.rest;
        }
      } else if (!CONTAINER_FLAGS_LONG.has(name) || eq > 0) return null;
      continue;
    }
    if (word.startsWith("-") && word.length > 1) {
      for (let k = 1; k < word.length; k++) {
        const c = word[k] as string;
        if (CONTAINER_VALUE_SHORT[mode].includes(c)) {
          if (c === "w") whole = true;
          if (k === word.length - 1) {
            const v = nextWord(rest);
            if (v === null) return null;
            rest = v.rest;
          }
          break;
        }
        if (!CONTAINER_FLAGS_SHORT.includes(c)) return null;
      }
      continue;
    }
    serviceSeen = true;
  }
  if (!serviceSeen || rest === "") return null;
  return { rest: unwrapShellC(rest), info: { whole } };
}

/** `sh|bash [-xc] "<cmd>"` with one quoted payload and no unquoted shell operator gives the payload; anything else stays as written. */
function unwrapShellC(s: string): string {
  const sh = /^(?:sh|bash)\s+-[a-zA-Z]*c\s+/.exec(s);
  if (!sh) return s;
  const w = nextWord(s.slice(sh[0].length));
  if (w === null || w.rest !== "" || w.word.length < 2 || !/^["']/.test(w.word) || !w.word.endsWith(w.word[0] as string)) return s;
  const payload = unquote(w.word).trim();
  const segs = splitSegments(stripHeredocs(payload));
  if (payload === "" || segs.length !== 1 || (segs[0] as Segment).op !== "") return s;
  return payload;
}

function walkPrefixes(seg: string): { stripped: string; negated: boolean; container: ContainerInfo | null } {
  let s = seg.trim();
  let negated = false;
  let container = null as ContainerInfo | null;
  for (let guard = 0; guard < 20; guard++) {
    let changed = false;
    const wrapped = stripWrapper(s);
    if (wrapped !== null && wrapped !== s) {
      s = wrapped.trimStart();
      changed = true;
    }
    const boxed = stripContainerWrapper(s);
    if (boxed !== null) {
      s = boxed.rest.trimStart();
      container = { whole: (container?.whole ?? false) || boxed.info.whole };
      changed = true;
    }
    // A closed `((...))` arithmetic command is not a `(` subshell prefix (also after `!` was stripped).
    const arithmetic = (): boolean => s.startsWith("((") && checkArithmeticOpener(s, 0, true) !== null;
    if (arithmetic()) break;
    for (const re of PREFIXES) {
      if (arithmetic()) break;
      const m = re.exec(s);
      if (m && m[0].length > 0) {
        // `/^[({!]\s*/` consumes one of `(`, `{`, `!`. Only a sole `!` is negation.
        if (/^!\s*$/.test(m[0])) negated = true;
        s = s.slice(m[0].length).trimStart();
        changed = true;
      }
    }
    if (!changed) break;
  }
  return { stripped: s, negated, container };
}

export function stripPrefixes(seg: string): string {
  return walkPrefixes(seg).stripped;
}

/** Like `stripPrefixes`, and tells whether a container wrapper (`docker exec`, `docker compose exec|run`) was stripped. */
export function prefixInfo(seg: string): { stripped: string; container: ContainerInfo | null } {
  const { stripped, container } = walkPrefixes(seg);
  return { stripped, container };
}

/** `yarn workspace <w> <script>`: index of the script word after the two workspace words, or `i` when `toks[i]` is not that form. */
export function skipYarnWorkspace(pm: string, toks: readonly string[], i: number): number {
  return pm === "yarn" && toks[i] === "workspace" && toks[i + 1] !== undefined && toks[i + 2] !== undefined ? i + 2 : i;
}

/** True when the PREFIXES walk of `stripPrefixes` consumed a `!` (`time ! T`, `! time T`, `! FOO=1 T`). */
export function isNegated(seg: string): boolean {
  return walkPrefixes(seg).negated;
}

/** Strips "./" and bin directories from the first token ("./node_modules/.bin/vitest" -> "vitest"). */
export function normalizeFirstToken(s: string): string {
  const m = /^(\S+)/.exec(s);
  if (!m || m[1] === undefined) return s;
  let tok = m[1];
  const bin = /^(?:\.{0,2}\/)?(?:[\w.~-]+\/)*\.?bin\/([\w.-]+)$/.exec(tok);
  if (bin && bin[1] !== undefined) tok = bin[1];
  else if (tok.startsWith("./")) tok = tok.slice(2);
  return tok + s.slice(m[1].length);
}

export function tokens(s: string): string[] {
  return s.split(/\s+/).filter((t) => t !== "");
}

function hasHelpFlag(toks: string[]): boolean {
  // `-v` is the version flag of tsc and vitest only (pytest -v is verbose).
  const lowerV = toks[0] === "tsc" || toks[0] === "vitest";
  return toks.some((t) => t === "--help" || t === "-h" || t === "--version" || t === "-V" || (lowerV && t === "-v"));
}

/** Flags that make a test, lint or type-check tool print configuration or a list instead of running (`tsc --showConfig`, `eslint --init`, `jest --list`, `go test -list`). */
const NO_OP_FLAGS = new Set(["--showConfig", "--init", "--list", "--listTests", "-list", "--print-config"]);

/** A tool call that only shows its config or lists tests runs no check. Script files are left alone: their arguments are their own. */
function isNoOpInvocation(toks: string[]): boolean {
  if (/\.sh$/.test(toks.find((t) => !/^(?:bash|sh|zsh)$/.test(t)) ?? "")) return false;
  return toks.slice(1).some((t) => NO_OP_FLAGS.has(t) || t.startsWith("-list="));
}

/** `--dry-run` (and `make -n`) prints what would run instead of running it. */
function isDryRun(toks: string[]): boolean {
  return toks.some((t) => t === "--dry-run" || t === "--dryrun" || t === "--just-print") || (toks[0] === "make" && toks.some((t) => t === "-n" || isMakeQuestion(t)));
}

/**
 * `make -q` / `--question` only asks whether the target is up to date.
 * A short cluster counts only when every letter is a flag that takes no argument (`-qk`).
 * `-Iquery` is `-I` plus a directory, and make still runs the recipe.
 */
function isMakeQuestion(t: string): boolean {
  return t === "--question" || t === "-q" || /^-[BdeiknpqRrsStw]*q[BdeiknpqRrsStw]*$/.test(t);
}

const SCRIPT_RUNNERS = new Set(["pnpm", "npm", "yarn", "bun", "turbo"]);
const SCRIPT_FIX_NAMES = new Set(["lint:fix", "lint-fix", "fix:lint"]);

function findTurboScript(toks: readonly string[]): string | null {
  const opts = parseArgs(toks, 1, TURBO_VALUE_OPTS);
  const tasks = opts.pos[0] === "run" ? opts.pos.slice(1) : opts.pos;
  return tasks[0] ?? null;
}

function findPackageManagerScript(pm: string, toks: readonly string[]): { script: string; scriptIndex: number } | null {
  const valueOpts = PM_VALUE_OPTS[pm] ?? new Set<string>();
  let i = 1;
  const skipOptions = (): void => {
    while (i < toks.length) {
      const t = toks[i]!;
      if (t === "--") {
        i++;
        break;
      }
      if (t.startsWith("-") && t !== "-") {
        const eq = t.indexOf("=");
        if (t.startsWith("--") && eq > 0) {
          i++;
        } else if (valueOpts.has(t)) {
          i += 2;
        } else {
          i++;
        }
      } else {
        break;
      }
    }
  };
  skipOptions();
  i = skipYarnWorkspace(pm, toks, i);
  const word = toks[i];
  if (word === undefined) return null;
  if (word === "run" || word === "run-script") {
    i++;
    skipOptions();
    const script = toks[i];
    return script !== undefined ? { script, scriptIndex: i } : null;
  }
  return { script: word, scriptIndex: i };
}

function getRunnerScript(toks: readonly string[]): string | null {
  const head = toks[0] as string;
  if (head === "turbo") return findTurboScript(toks);
  if (head === "pnpm" || head === "npm" || head === "yarn" || head === "bun") {
    const res = findPackageManagerScript(head, toks);
    if (!res) return null;
    if (res.script === "turbo") return findTurboScript(toks.slice(res.scriptIndex));
    return res.script;
  }
  return null;
}

function isFixerFlag(t: string): boolean {
  if (t === "--fix-dry-run" || t.startsWith("--fix-dry-run=")) return false;
  return (
    t === "--fix" ||
    t.startsWith("--fix=") ||
    t.startsWith("--fix-type") ||
    t === "--fix-only" ||
    t.startsWith("--fix-only=") ||
    t === "--write" ||
    t.startsWith("--write=") ||
    t === "--apply" ||
    t.startsWith("--apply=") ||
    t === "--apply-unsafe" ||
    t.startsWith("--apply-unsafe=") ||
    t === "--unsafe" ||
    t.startsWith("--unsafe=")
  );
}

function isScriptAutofix(toks: readonly string[]): boolean {
  if (toks.length < 2) return false;
  const head = toks[0] as string;
  if (!SCRIPT_RUNNERS.has(head)) return false;
  if (toks.some((t) => t === "--fix-dry-run" || t.startsWith("--fix-dry-run="))) return false;

  const script = getRunnerScript(toks);
  if (script === null) return false;

  if (SCRIPT_FIX_NAMES.has(script)) return true;

  if (script === "lint" || script.startsWith("lint:") || script === "check") {
    return toks.some(isFixerFlag);
  }

  return false;
}

/** Snapshot-update flags, exact tokens only (`--update` never swallows `--update-snapshots`). */
function isUpdateFlag(t: string): boolean {
  return (
    t === "-u" ||
    t === "--update" ||
    t.startsWith("--update=") ||
    t === "--updateSnapshot" ||
    t.startsWith("--updateSnapshot=") ||
    t === "--update-snapshots" ||
    t.startsWith("--update-snapshots=")
  );
}

/** A test run that rewrites its own expectations (`vitest -u`, `pnpm test -- --updateSnapshot`) proves nothing. */
function isSnapshotUpdateRun(toks: readonly string[]): boolean {
  if (!toks.some(isUpdateFlag)) return false;
  const head = toks[0] as string;
  if (head === "vitest" || head === "jest" || head === "playwright") return true;
  if (!SCRIPT_RUNNERS.has(head)) return false;
  const script = getRunnerScript(toks);
  if (script === null) return false;
  if (script === "vitest" || script === "jest") return true;
  return script === "test" || script.startsWith("test:");
}

const TOX_VALUE_OPTS = new Set(["-e", "-c", "--conf", "-f", "-x", "--override", "--root", "--workdir", "--work-dir", "--installpkg", "-k", "--skip-env", "--runner", "--discover"]);
const TOX_NO_RUN_FLAGS = new Set(["-l", "--listenvs", "-a", "--listenvs-all", "--showconfig", "--notest", "--version", "--help"]);
const TOX_NO_RUN_COMMANDS = new Set(["list", "l", "config", "c", "devenv", "d", "exec", "e", "depends", "de", "quickstart", "q"]);
const NOX_NO_RUN_FLAGS = new Set(["-l", "--list", "--list-sessions", "--json", "--version", "--help"]);
const MOCHA_NO_RUN_FLAGS = new Set(["-w", "--watch", "--list-interfaces", "--list-reporters"]);

/** Runners that list, configure or watch instead of running once (`tox -l`, `nox --list`, `mocha -w`, `playwright test --ui`). Arguments after `--` are the tool's own. */
function isRunnerNoRun(s: string, toks: string[]): boolean {
  const cut = toks.indexOf("--");
  const own = cut < 0 ? toks : toks.slice(0, cut);
  if (/^tox(?:\s|$)/.test(s)) {
    if (own.slice(1).some((t) => TOX_NO_RUN_FLAGS.has(t))) return true;
    return TOX_NO_RUN_COMMANDS.has(parseArgs(own, 1, TOX_VALUE_OPTS).pos[0] ?? "");
  }
  if (/^nox(?:\s|$)/.test(s)) return own.slice(1).some((t) => NOX_NO_RUN_FLAGS.has(t));
  if (/^mocha(?:\s|$)/.test(s)) return own.slice(1).some((t) => MOCHA_NO_RUN_FLAGS.has(t) || t.startsWith("--list-"));
  if (/^playwright\s+test(?:\s|$)/.test(s)) return own.slice(1).some((t) => t === "--ui" || t.startsWith("--ui-"));
  if (/^rspec(?:\s|$)/.test(s)) return own.slice(1).some((t) => t === "-v");
  if (/^swift\s+test\b/.test(s)) return own.slice(2).some((t) => t === "-l" || t === "--list-tests" || t === "--build-tests" || t === "--show-codecov-path") || own[2] === "list";
  if (/^ctest(?:\s|$)/.test(s)) return own.slice(1).some((t) => t === "-N" || t === "--show-only" || t.startsWith("--show-only=") || t.startsWith("--help"));
  if (/^(?:bazel|bazelisk)\s/.test(s)) return own.slice(1).includes("--nobuild");
  if (/^(?:php\s+(?:-\S+\s+)*(?:\S*\/)?)?phpunit(?:\s|$)/.test(s)) return own.slice(1).some((t) => t.startsWith("--list-") || t === "--generate-configuration" || t === "--migrate-configuration" || t === "--check-version");
  return false;
}

/** `gh run watch` only fails the command with `--exit-status`; `ruff check --fix` edits files instead of checking. */
function isExcludedForm(s: string, toks: string[]): boolean {
  if (isScriptAutofix(toks)) return true;
  if (/^cargo\s+clippy\b/.test(s) && toks.includes("--fix")) return true;
  if (isSnapshotUpdateRun(toks)) return true;
  if (isRunnerNoRun(s, toks)) return true;
  const eslintIdx = toks.indexOf("eslint");
  if (eslintIdx !== -1 && (eslintIdx === 0 || /^(?:pnpm|npm|yarn|bun|npx|bunx)$/.test(toks[0]!))) {
    if (toks.some((t) => t === "--fix" || t.startsWith("--fix=") || t.startsWith("--fix-type"))) return true;
  }
  const biomeIdx = toks.indexOf("biome");
  if (biomeIdx !== -1 && (biomeIdx === 0 || /^(?:pnpm|npm|yarn|bun|npx|bunx)$/.test(toks[0]!))) {
    const BIOME_FIX = new Set(["--write", "--fix", "--apply", "--apply-unsafe", "--unsafe"]);
    if (toks.some((t) => BIOME_FIX.has(t) || BIOME_FIX.has(t.split("=")[0]!))) return true;
  }
  if (/^(?:python3?(?:\.\d+)?\s+(?:-\S+\s+)*-m\s+)?ruff\s+check\b/.test(s)) return toks.some((t) => t === "--fix" || t.startsWith("--fix-only") || t.startsWith("--fix="));
  if (/^deno\s+lint\b/.test(s)) return toks.includes("--fix");
  // Listing and collecting commands do not run any test.
  if (/^(?:pytest|py\.test)(?:\s|$)/.test(s) || /^python3?(?:\.\d+)?\s+(?:-\S+\s+)*-m\s+pytest\b/.test(s)) return toks.some((t) => t === "--collect-only" || t === "--co");
  if (/^jest(?:\s|$)/.test(s)) return toks.includes("--listTests");
  if (/^vitest(?:\s|$)/.test(s)) return toks.slice(1).find((t) => !t.startsWith("-")) === "list";
  if (/^cargo\s/.test(s)) return toks.includes("--no-run");
  if (/^dotnet\s+test\b/.test(s)) return toks.includes("--list-tests");
  return false;
}

function isGhWatch(s: string, toks: string[]): boolean | null {
  if (!/^gh\s+run\s+watch\b/.test(s)) return null;
  return toks.includes("--exit-status");
}

function isCheckScriptName(name: string, repo: RepoScripts | undefined): boolean {
  if (repo?.packageScripts.includes(name)) return true;
  const base = name.split(":")[0] ?? name;
  return CHECK_SCRIPT_NAMES.has(base);
}

export const NX_VALUE_OPTS = new Set([
  "-t",
  "--targets",
  "-p",
  "--projects",
  "-c",
  "--configuration",
  "--parallel",
  "--max-parallel",
  "--output-style",
  "--runner",
  "--base",
  "--head",
  "--exclude",
  "--files",
  "--port",
  "--host",
  "--project",
  "--target",
]);

/** Comma-separated task names from one or more option values, e.g. `-t lint,test`. */
function taskNames(values: readonly string[]): string[] {
  return values
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter((v) => v !== "");
}

function matchTurbo(toks: string[], repo: RepoScripts | undefined): boolean {
  // `--dry` and `--graph` only print the task graph; `--dry=json`/`--dry-run=json` do too.
  if (toks.some((t) => t === "--dry" || t.startsWith("--dry=") || t === "--dry-run" || t.startsWith("--dry-run=") || t === "--graph" || t.startsWith("--graph="))) return false;
  const opts = parseArgs(toks, 1, TURBO_VALUE_OPTS);
  const tasks = opts.pos[0] === "run" ? opts.pos.slice(1) : opts.pos;
  return tasks.some((t) => isCheckScriptName(t, repo));
}

function nxTarget(spec: string): string | null {
  // `nx run <project>:<target>[:<configuration>]`.
  const colon = spec.indexOf(":");
  return colon < 0 ? null : spec.slice(colon + 1);
}

function matchNx(toks: string[], repo: RepoScripts | undefined): boolean {
  // `nx --graph` writes the project graph instead of running tasks.
  if (toks.some((t) => t === "--graph" || t.startsWith("--graph="))) return false;
  const opts = parseArgs(toks, 1, NX_VALUE_OPTS);
  const command = opts.pos[0];
  if (command === "run-many" || command === "affected") {
    return taskNames(valsOf(opts, "-t", "--targets")).some((t) => isCheckScriptName(t, repo));
  }
  if (command === "run") {
    const target = opts.pos[1] === undefined ? null : nxTarget(opts.pos[1] as string);
    return target !== null && isCheckScriptName(target, repo);
  }
  if (command === undefined) return false;
  return isCheckScriptName(command, repo);
}

function matchTaskRunner(head: string, toks: string[], repo: RepoScripts | undefined): boolean {
  return head === "turbo" ? matchTurbo(toks, repo) : matchNx(toks, repo);
}

function matchPackageManager(pm: string, toks: string[], repo: RepoScripts | undefined): boolean {
  const valueOpts = PM_VALUE_OPTS[pm] ?? new Set<string>();
  let i = 1;
  const skipOptions = (): void => {
    while (i < toks.length && (toks[i] as string).startsWith("-")) {
      i += valueOpts.has(toks[i] as string) ? 2 : 1;
    }
  };
  skipOptions();
  i = skipYarnWorkspace(pm, toks, i);
  const word = toks[i];
  if (word === undefined) return false;
  if (word === "exec" || word === "dlx") {
    i++;
    if (toks[i] === "--") i++;
    return matchSegment(toks.slice(i).join(" "), repo);
  }
  if (pm !== "npm" && (PM_CHECK_BINS.has(word) || PM_SUBCOMMAND_BINS.has(word)) && !repo?.packageScripts.includes(word)) return matchSegment(toks.slice(i).join(" "), repo);
  if (word === "turbo" || word === "nx") return matchTaskRunner(word, toks.slice(i), repo);
  if (word === "run" || word === "run-script") {
    i++;
    skipOptions();
    const script = toks[i];
    return script !== undefined && isCheckScriptName(script, repo);
  }
  if (pm === "bun" && word === "test") return true;
  return isCheckScriptName(word, repo);
}

function matchMake(toks: string[], repo: RepoScripts | undefined): boolean {
  const valueOpts = new Set(["-C", "-f", "-j", "--directory", "--file", "--jobs"]);
  for (let i = 1; i < toks.length; i++) {
    const t = toks[i] as string;
    if (t.startsWith("-")) {
      if (valueOpts.has(t)) i++;
      continue;
    }
    if (t.includes("=")) continue;
    if (MAKE_TARGETS.has(t) || repo?.makeTargets.includes(t)) return true;
  }
  return false;
}

function matchJust(toks: string[]): boolean {
  const valueOpts = new Set(["-d", "-f", "--working-directory", "--justfile", "--chooser", "--color", "--shell"]);
  for (let i = 1; i < toks.length; i++) {
    const t = toks[i] as string;
    if (t.startsWith("-")) {
      if (valueOpts.has(t)) i++;
      continue;
    }
    if (t.includes("=")) continue; // variable override (`just x=1 test`)
    return JUST_RECIPES.has(t); // the first recipe decides; later words are its arguments
  }
  return false;
}

function matchScriptFile(toks: string[], repo: RepoScripts | undefined): boolean {
  let i = 0;
  if (/^(?:bash|sh|zsh)$/.test(toks[0] ?? "")) {
    i = 1;
    while (i < toks.length && (toks[i] as string).startsWith("-")) {
      // `bash -n script` only checks the syntax: it runs nothing.
      if (/^-[A-Za-z]*n[A-Za-z]*$/.test(toks[i] as string)) return false;
      i++;
    }
  }
  const path = toks[i];
  if (path === undefined) return false;
  const clean = path.replace(/^\.\//, "");
  if (SCRIPT_FILE_RE.test(clean)) return true;
  return repo?.scriptFiles.some((f) => f.replace(/^\.\//, "") === clean) ?? false;
}

export const SIMPLE_RES: RegExp[] = [
  /^(?:tsc|vitest|jest|eslint|pytest|py\.test|mypy|flake8|golangci-lint)(?:\s|$)/,
  /^biome\s+(?:check|lint|ci)\b/,
  /^node\s+(?:\S+\s+)*--test\b/,
  /^python3?(?:\.\d+)?\s+(?:-\S+\s+)*-m\s+(?:(?:pytest|unittest|mypy|flake8|pylint)\b|ruff\s+(?:check\b|format\s+(?:\S+\s+)*--check\b)|black\s+(?:\S+\s+)*--check\b)/,
  /^deno\s+(?:test|lint|check)\b/,
  /^ruff\s+(?:check\b|format\s+(?:\S+\s+)*--check\b)/,
  /^go\s+(?:test|vet|build)\b/,
  /^cargo\s+(?:\+\S+\s+)?(?:test|check|clippy|build|nextest)\b/,
  /^dotnet\s+(?:test|build)\b/,
  /^(?:python3?(?:\.\d+)?\s+(?:-\S+\s+)*)?(?:\S*\/)?manage\.py\s+test\b/,
  /^(?:bats|shellcheck|hadolint)(?:\s|$)/,
  /^(?:tox|nox|mocha|rspec|ctest)(?:\s|$)/,
  /^(?:mix|swift)\s+test(?:\s|$)/,
  /^(?:bazel|bazelisk)\s+(?:--[\w-]+=\S+\s+)*test(?:\s|$)/,
  /^(?:php\s+(?:-\S+\s+)*(?:\S*\/)?)?phpunit(?:\s|$)/,
  /^playwright\s+test(?:\s|$)/,
  /^cypress\s+run(?:\s|$)/,
  /^gh\s+pr\s+checks\b/,
  /^mvnw?\s+(?:.*\s)?(?:test|verify|package)(?:\s|$)/,
  /^gradlew?\s+(?:.*\s)?(?:test|check|build)(?:\s|$)/,
];

/** Is this (prefix-stripped) segment a check command? */
export function matchSegment(raw: string, repo: RepoScripts | undefined): boolean {
  const s = normalizeFirstToken(stripPrefixes(raw));
  if (s === "") return false;
  const toks = tokens(s);
  if (hasHelpFlag(toks) || isDryRun(toks) || isNoOpInvocation(toks)) return false;
  const gh = isGhWatch(s, toks);
  if (gh !== null) return gh;
  if (isExcludedForm(s, toks)) return false;
  const head = toks[0] as string;
  if (head === "pnpm" || head === "npm" || head === "yarn" || head === "bun") {
    return matchPackageManager(head, toks, repo);
  }
  if (head === "turbo" || head === "nx") return matchTaskRunner(head, toks, repo);
  if (head === "make") return matchMake(toks, repo);
  if (head === "just") return matchJust(toks);
  if (SIMPLE_RES.some((re) => re.test(s))) return true;
  return matchScriptFile(toks, repo);
}

/** The cypress record key (`--key`, `-k`, `--record-key`) is a secret: its value never reaches a label. */
const CYPRESS_KEY_RE = /(\s(?:--key|--record-key|-k))(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)/g;

function labelOf(raw: string): string {
  let s = normalizeFirstToken(stripPrefixes(raw)).replace(/\s+/g, " ");
  if (/\bcypress run\b/.test(s)) s = s.replace(CYPRESS_KEY_RE, "$1 [redacted]");
  return cutForDisplay(s, LABEL_MAX);
}

const GIT_PREFIX = /^git\s+(?:-C\s+\S+\s+|-c\s+\S+\s+)*/;

/** `git restore|stash ...` or `git checkout -- file` / `git checkout .` / `git checkout path/file`. */
function isMutationProbe(raw: string): boolean {
  const s = normalizeFirstToken(stripPrefixes(raw));
  const m = GIT_PREFIX.exec(s);
  if (!m) return false;
  const toks = tokens(s.slice(m[0].length));
  const sub = toks[0];
  if (sub === "stash") return !["pop", "apply", "list", "show"].includes(toks[1] ?? "");
  if (sub === "restore") return true;
  if (sub !== "checkout") return false;
  const rest = toks.slice(1);
  if (rest.some((t) => t === "-b" || t === "-B" || t === "--orphan")) return false;
  return rest.some((t) => t === "--" || t === "." || (!t.startsWith("-") && /[./]/.test(t)));
}

const FILTER_HEADS = new Set(["grep", "egrep", "fgrep", "rg", "awk", "gawk", "mawk"]);

/** `grep|rg|awk ...` or `sed -n ...`: a pure output filter whose own exit code (no match) says nothing about the check. */
function isFilterSegment(raw: string): boolean {
  const toks = tokens(normalizeFirstToken(stripPrefixes(raw)));
  const head = toks[0] ?? "";
  if (FILTER_HEADS.has(head)) return true;
  return head === "sed" && toks.slice(1).some((t) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(t) || t === "--quiet" || t === "--silent");
}

/**
 * A chained command is a check when any segment is a check. The exit code belongs to the last command
 * of the whole chain, so the result is `unreliable` when any later top-level `|`, `||`, `;` or newline
 * can mask a check (`A && B || C`), when the check segment itself is followed by `&`, or when the check
 * passes `--exit-zero` (exit 0 hides whatever it found).
 */
export function classifyCommand(command: string, repo?: RepoScripts): CommandClass {
  try {
    if (typeof command !== "string" || command.trim() === "") return NOT_CHECK;
    const segs = splitSegments(stripHeredocs(command));
    const labels: string[] = [];
    let unreliable = false;
    let mutationProbe = false;
    let firstCheck = -1;
    segs.forEach((seg, i) => {
      if (!matchSegment(seg.text, repo)) return;
      if (firstCheck < 0) firstCheck = i;
      labels.push(labelOf(seg.text));
      // The exit code belongs to the last foreground command, so a later `|`, `||`, `;`, newline or `&`
      // (including `&` on the last segment: `A && B &`) can mask this check.
      const tail = segs.slice(i);
      if (tail.some((s, k) => s.op === "&" || (k < tail.length - 1 && (s.op === "|" || s.op === "||" || s.op === ";" || s.op === "\n")))) unreliable = true;
      // `--exit-zero` (flake8, eslint-style) makes the tool exit 0 whatever it found: only its output can show a failure.
      if (tokens(normalizeFirstToken(stripPrefixes(seg.text))).some((t) => t === "--exit-zero")) unreliable = true;
    });
    if (labels.length === 0) return NOT_CHECK;
    for (let j = firstCheck + 1; j < segs.length; j++) {
      if (isMutationProbe((segs[j] as Segment).text)) mutationProbe = true;
    }
    if (mutationProbe) unreliable = true;
    let label = labels.join(" + ");
    label = cutForDisplay(label, LABEL_TOTAL_MAX);
    return { isCheck: true, label, unreliable, mutationProbe };
  } catch {
    return NOT_CHECK;
  }
}


/** Walk back across `|` to the pipeline head (`&&`/`||` bind to the whole pipeline). */
function pipelineHeadIndex(segs: readonly Segment[], i: number): number {
  let k = i;
  while (k > 0 && (segs[k - 1] as Segment).op === "|") k--;
  return k;
}

/** An earlier check chained by `&&` to this pipeline (stop at `;`, `\n`, `||`, `&`). */
function andChainedEarlierCheck(segs: readonly Segment[], i: number, repo?: RepoScripts): boolean {
  const head = pipelineHeadIndex(segs, i);
  for (let k = head - 1; k >= 0; k--) {
    if ((segs[k] as Segment).op !== "&&") break;
    if (matchSegment((segs[k] as Segment).text, repo)) return true;
  }
  return false;
}

/**
 * A check whose output goes straight into a filter (`| grep|rg|awk|sed -n`): the exit code is the filter's
 * ("no match" is 1), so a non-zero exit is not a check outcome and only the output can show a failure.
 */
export function isFilteredCheck(command: string, repo?: RepoScripts): boolean {
  try {
    if (typeof command !== "string" || command.trim() === "") return false;
    const segs = splitSegments(stripHeredocs(command));
    return segs.some((seg, i) => {
      const rest = segs.slice(i + 1);
      if (!(seg.op === "|" && rest.length > 0 && matchSegment(seg.text, repo) && rest.every((s, j) => isFilterSegment(s.text) && (j === rest.length - 1 || s.op === "|")))) {
        return false;
      }
      // An earlier check chained by `&&` (`go vet && go test | grep FAIL`) owns a non-zero exit.
      // `;` / newline / `||` / `&` discard that earlier exit (`go vet; go test | grep FAIL` stays filtered).
      return !andChainedEarlierCheck(segs, i, repo);
    });
  } catch {
    return false;
  }
}
