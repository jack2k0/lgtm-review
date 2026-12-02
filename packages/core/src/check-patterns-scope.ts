import { splitSegments, stripHeredocs } from "./check-patterns-segments.js";
import {
  matchSegment,
  parseArgs,
  valsOf,
  normalizeFirstToken,
  prefixInfo,
  unquote,
  NX_VALUE_OPTS,
  PM_CHECK_BINS,
  PM_SUBCOMMAND_BINS,
  PM_VALUE_OPTS,
  SIMPLE_RES,
  TURBO_VALUE_OPTS,
  type RepoScripts,
} from "./check-patterns-classify.js";

// --- Check scope ------------------------------------------------------------------------------

function cleanPart(p: string): string {
  let s = p;
  while (s.startsWith("./")) s = s.slice(2);
  while (s.length > 1 && s.endsWith("/")) s = s.slice(0, -1);
  return s;
}

function joinPrefix(prefix: string | null, part: string): string {
  const c = cleanPart(part);
  if (c.startsWith("/")) return c;
  if (c === "" || c === ".") return prefix ?? ".";
  return prefix === null ? c : `${prefix}/${c}`;
}

/** Collapses `.` and `x/..` segments of a path as written (`../x/..` gives `..`); leading `..` stay. */
function collapseDots(p: string): string {
  const abs = p.startsWith("/");
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === ".." && out.length > 0 && out[out.length - 1] !== "..") out.pop();
    else if (seg === ".." && abs) continue;
    else out.push(seg);
  }
  const joined = out.join("/");
  return abs ? `/${joined}` : joined === "" ? "." : joined;
}

function dirOfFileRoot(p: string, exts: readonly string[]): string {
  if (!exts.some((e) => p.endsWith(e))) return p;
  const i = p.lastIndexOf("/");
  return i < 0 ? "." : i === 0 ? "/" : p.slice(0, i);
}

/** A glob keeps its part before the first `*?[{` up to the last `/`. */
function globRoot(p: string): string {
  const g = p.search(/[*?[{]/);
  if (g < 0) return p;
  const head = p.slice(0, g);
  const i = head.lastIndexOf("/");
  return i < 0 ? "." : i === 0 ? "/" : head.slice(0, i);
}

function orDot(roots: string[]): string[] {
  return roots.length > 0 ? roots : ["."];
}

/** pnpm/bun filter: only path-style filters can be placed without the file system. */
function pathFilter(raw: string): string | null {
  // A glob or a comma list selects several projects; `{dir}` alone is pnpm's directory selector.
  if (/[*?[]/.test(raw) || /\{[^}]*,/.test(raw)) return null;
  const braced = /^(?:\.\.\.|\^)*\{[^{}]+\}(?:\.\.\.)?$/.test(raw);
  if (!braced && /[{}]/.test(raw)) return null;
  const f = raw.replace(/[{}]/g, "").replace(/^(?:\.\.\.|\^)+/, "").replace(/(?:\.\.\.)+$/, "");
  return braced || f.startsWith("./") || f.startsWith("../") ? f : null;
}

const PM_SCOPE_VALUE_OPTS = new Set(["-C", "--dir", "--filter", "-F", "--prefix", "-w", "--workspace", "--cwd"]);

function pmRoots(head: string, toks: string[]): string[] | null {
  // npm accepts its scope options after the script name (`npm test --prefix dir`), so scan every token.
  const opts = parseArgs(toks, 1, new Set([...PM_SCOPE_VALUE_OPTS, ...(PM_VALUE_OPTS[head] ?? [])]), head !== "npm");
  const roots: string[] = [];
  if (head === "pnpm" || head === "bun") {
    if (head === "pnpm" && (opts.flags.has("-r") || opts.flags.has("--recursive") || opts.vals.has("--recursive"))) return null;
    roots.push(...valsOf(opts, head === "pnpm" ? "-C" : "--cwd", "--dir"));
    for (const f of valsOf(opts, "--filter", "-F")) {
      const p = pathFilter(f);
      if (p === null) return null;
      roots.push(p);
    }
  } else if (head === "npm") {
    roots.push(...valsOf(opts, "--prefix"));
    for (const x of valsOf(opts, "-w", "--workspace")) {
      if (!x.includes("/") || x.startsWith("@")) return null;
      roots.push(x);
    }
  } else {
    if (opts.pos[0] === "workspace") return null;
    roots.push(...valsOf(opts, "--cwd"));
  }
  return orDot(roots);
}

/** A task runner run directly through a package manager (`pnpm turbo …`, `yarn nx …`). */
function pmTaskRunner(head: string, toks: string[]): { head: string; toks: string[]; idx: number } | null {
  const valueOpts = new Set([...PM_SCOPE_VALUE_OPTS, ...(PM_VALUE_OPTS[head] ?? [])]);
  let i = 1;
  while (i < toks.length && (toks[i] as string).startsWith("-")) i += valueOpts.has(toks[i] as string) ? 2 : 1;
  const word = toks[i];
  if (word !== "turbo" && word !== "nx") return null;
  return { head: word, toks: toks.slice(i), idx: i };
}

/** A check binary run through a package manager (`pnpm vitest …`, `bun -C dir tsc`). */
function pmBinary(head: string, toks: string[]): { toks: string[]; idx: number } | null {
  if (head === "npm") return null;
  const valueOpts = new Set([...PM_SCOPE_VALUE_OPTS, ...(PM_VALUE_OPTS[head] ?? [])]);
  let i = 1;
  while (i < toks.length && (toks[i] as string).startsWith("-")) i += valueOpts.has(toks[i] as string) ? 2 : 1;
  const word = toks[i];
  if (word === undefined || !(PM_CHECK_BINS.has(word) || PM_SUBCOMMAND_BINS.has(word))) return null;
  return { toks: toks.slice(i), idx: i };
}

const VITEST_OPTS = new Set(
  "-c --config -r --root --dir --project -t --testNamePattern --reporter --environment --pool --shard --outputFile --mode --bail --maxWorkers --minWorkers --testTimeout --hookTimeout --teardownTimeout --retry --repeats --exclude --include --workspace --setupFiles --env --maxConcurrency".split(
    " ",
  ),
);
const JEST_OPTS = new Set(
  "-c --config -t --testNamePattern --selectProjects --shard --reporters --outputFile --rootDir -w --maxWorkers --testPathPattern --testPathPatterns --bail --minWorkers --testTimeout --retry --retryTimes --maxConcurrency --cacheDirectory --coverageDirectory --env --globals --globalSetup --globalTeardown --haste --moduleNameMapper --prettierPath --resolver --runner --setupFiles --setupFilesAfterEnv --snapshotResolver --testEnvironmentOptions --testResultsProcessor --testRunner --testSequencer --transform --workerIdleMemoryLimit --displayName --seed".split(
    " ",
  ),
);
const PYTEST_OPTS = new Set("-k -m -c -p -n -o --rootdir --maxfail --tb --junitxml --cov --ignore --deselect --durations".split(" "));
const GO_OPTS = new Set("-run -bench -count -timeout -tags -coverprofile -cpu -parallel -p -benchtime -o -exec -covermode -coverpkg -ldflags -gcflags".split(" "));
const TSC_OPTS = new Set("-p --project --outDir --target --module --lib --rootDir --declarationDir --jsx --moduleResolution".split(" "));
const LINT_OPTS = new Set(
  "-c --config --ext -f --format --max-warnings -o --output-file --rule --parser --ignore-path --cache-location --select --ignore --extend-select --target-version --line-length --output-format --config-file --python-version --cache-dir".split(" "),
);
const DOTNET_OPTS = new Set("-c --configuration -f --framework --filter -v --verbosity -r --runtime --logger -o --output -p -a --arch --os".split(" "));
const MOCHA_OPTS = new Set("--spec --require -r --config --grep -g --reporter -R --timeout -t --ignore --extension --jobs -j --file --node-option --reporter-option -O --slow -s --retries --fgrep -f --ui -u --package --watch-files --watch-ignore".split(" "));
const PLAYWRIGHT_OPTS = new Set("-c --config -g --grep -j --workers --project --reporter --shard --retries --timeout --max-failures --output --repeat-each --grep-invert --global-timeout --tsconfig --trace --ui-host --ui-port".split(" "));
const CYPRESS_OPTS = new Set("-b --browser -s --spec -P --project -c --config -C --config-file -e --env -t --tag --group --ci-build-id -k --key --record-key -r --reporter -o --reporter-options --port --testing-type".split(" "));
const TEST_FILE_EXTS = [".ts", ".js", ".mjs", ".cjs", ".mts", ".cts", ".tsx", ".jsx"];
const RSPEC_OPTS = new Set("-e --example -t --tag -r --require -I -O --options -f --format -o --out -P --pattern --exclude-pattern --default-path --seed --order --example-matches --backtrace-exclusion-pattern".split(" "));
const MIX_OPTS = new Set("--only --exclude --include --seed --max-failures --partitions --slowest --timeout --formatter --exit-status --profile-require".split(" "));
const SWIFT_OPTS = new Set("--filter --skip -c --configuration --num-workers --build-path --package-path --scratch-path --xunit-output --sanitize --jobs -j --vfs-overlay".split(" "));
const CTEST_OPTS = new Set("-R -E -L -LE -j --test-dir -C --timeout -I -O --output-log -T -D -M -S -A --repeat --stop-time --max-width --resource-spec-file --test-load --tests-regex --exclude-regex".split(" "));
const PHPUNIT_OPTS = new Set("-c --configuration --filter --testsuite --exclude-testsuite --group --exclude-group --bootstrap --log-junit --log-teamcity --log-testdox --coverage-clover --coverage-html --coverage-xml --coverage-php --coverage-cobertura --order-by --random-order-seed --cache-directory --include-path -d --test-suffix".split(" "));
const BAZEL_OPTS = new Set("-c --compilation_mode --config --test_filter --test_output --test_arg --test_env -j --jobs --runs_per_test --test_timeout --define".split(" "));
const MAKE_OPTS = new Set(["-C", "-f", "-j", "--directory", "--file", "--jobs"]);

function goRoot(arg: string): string | null {
  if (!arg.startsWith(".")) return null;
  if (arg === "..." || arg === "./...") return ".";
  const a = arg.endsWith("/...") ? arg.slice(0, -4) : arg;
  return a === "" ? "." : a;
}

/** Roots of a turbo/nx invocation as written; `null` when they cannot be placed. */
function taskRunnerRoots(head: string, toks: string[]): string[] | null {
  if (head === "turbo") {
    const o = parseArgs(toks, 1, TURBO_VALUE_OPTS);
    // `--affected` selects projects from git, so the set is unknown without the file system.
    if (o.flags.has("--affected") || o.vals.has("--affected")) return null;
    const roots: string[] = [];
    for (const f of valsOf(o, "--filter", "-F").map(unquote)) {
      const p = pathFilter(f);
      if (p === null) return null;
      roots.push(p);
    }
    return orDot(roots);
  }
  const o = parseArgs(toks, 1, NX_VALUE_OPTS);
  const command = o.pos[0];
  // run-many/affected default to every project; named projects cannot be placed.
  if (command !== "run-many" && command !== "affected") return null;
  return valsOf(o, "-p", "--projects").length === 0 ? ["."] : null;
}

/** Roots of one (prefix-stripped) check segment as written; `null` when they cannot be placed. */
function segmentRoots(toks: string[], s: string): string[] | null {
  const head = toks[0] as string;
  if (head === "pnpm" || head === "npm" || head === "yarn" || head === "bun") {
    const pmTask = pmTaskRunner(head, toks);
    if (pmTask !== null) {
      const pmBase = pmRoots(head, toks.slice(0, pmTask.idx));
      const task = taskRunnerRoots(pmTask.head, pmTask.toks);
      if (pmBase === null || task === null) return null;
      if (pmBase.length === 1 && pmBase[0] === ".") return task;
      if (task.length === 1 && task[0] === ".") return pmBase;
      return null; // `-C dir` plus a filter: the task runner's root is relative to the repo, not to `dir`
    }
    const pmBin = pmBinary(head, toks);
    if (pmBin !== null) {
      const pmBase = pmRoots(head, toks.slice(0, pmBin.idx));
      const inner = segmentRoots(pmBin.toks, pmBin.toks.join(" "));
      if (pmBase === null || inner === null) return null;
      if (pmBase.length === 1 && pmBase[0] === ".") return inner;
      if (inner.length === 1 && inner[0] === ".") return pmBase;
      return null; // `-C dir` plus paths: the tool's paths are relative to `dir`
    }
    return pmRoots(head, toks);
  }
  if (head === "turbo" || head === "nx") return taskRunnerRoots(head, toks);
  if (head === "make") {
    const o = parseArgs(toks, 1, MAKE_OPTS);
    const roots = valsOf(o, "-C", "--directory");
    // GNU make also accepts the attached form (`-Cpackages/web`).
    for (const t of toks) if (t.startsWith("-C") && t.length > 2) roots.push(t.slice(2));
    return orDot(roots);
  }
  if (head === "just") {
    const o = parseArgs(toks, 1, new Set(["-d", "-f", "--working-directory", "--justfile"]));
    return orDot(valsOf(o, "-d", "--working-directory"));
  }
  if (head === "gh") return null;
  if (!SIMPLE_RES.some((re) => re.test(s))) return null; // a script file: the script decides
  let tool = head;
  let args = toks.slice(1);
  if (/^python3?(?:\.\d+)?$/.test(head)) {
    const m = toks.indexOf("-m");
    if (m < 0) return ["."]; // manage.py test
    tool = toks[m + 1] ?? "";
    args = toks.slice(m + 2);
  } else if (head === "php") {
    tool = "phpunit";
    args = toks.slice(toks.findIndex((t) => /(?:^|\/)phpunit$/.test(t)) + 1);
  } else if (/manage\.py$/.test(head)) return ["."];
  switch (tool) {
    case "vitest": {
      if (args[0] === "related") return null;
      const o = parseArgs(args, 0, VITEST_OPTS);
      const pos = o.pos[0] === "run" || o.pos[0] === "watch" ? o.pos.slice(1) : o.pos;
      const base = valsOf(o, "--root", "--dir")[0];
      if (pos.length > 0) return base === undefined ? pos : pos.map((p) => joinPrefix(base, p));
      return orDot(valsOf(o, "--dir", "--root"));
    }
    case "jest": {
      const o = parseArgs(args, 0, JEST_OPTS);
      const base = valsOf(o, "--rootDir")[0];
      const paths = [...o.pos, ...valsOf(o, "--testPathPattern", "--testPathPatterns")];
      // Like vitest `--root`: a rootDir is the scope itself, or the directory relative paths are joined onto.
      if (base === undefined || cleanPart(base) === ".") return orDot(paths);
      return paths.length > 0 ? paths.map((p) => joinPrefix(base, p)) : [base];
    }
    case "mocha": {
      const o = parseArgs(args, 0, MOCHA_OPTS);
      return orDot([...o.pos, ...valsOf(o, "--spec")].map(unquote).map(globRoot));
    }
    case "playwright": {
      const o = parseArgs(args.slice(1), 0, PLAYWRIGHT_OPTS); // args[0] is `test`
      const config = valsOf(o, "--config", "-c")[0];
      const base = config === undefined ? null : dirOfFileRoot(config, TEST_FILE_EXTS);
      // A filter is a substring of file paths: only a path-like one can be placed.
      const paths = o.pos.filter((p) => p.includes("/") || TEST_FILE_EXTS.some((e) => p.endsWith(e)));
      if (o.pos.length > paths.length || paths.length === 0) return [base === null || base === "." ? "." : base];
      return paths.map((p) => dirOfFileRoot(globRoot(p), TEST_FILE_EXTS));
    }
    case "cypress": {
      const o = parseArgs(args.slice(1), 0, CYPRESS_OPTS); // args[0] is `run`
      const project = valsOf(o, "--project", "-P")[0];
      const specs = valsOf(o, "--spec", "-s").flatMap((v) => unquote(v).split(","));
      if (specs.length === 0) return [project === undefined ? "." : cleanPart(project)];
      return specs.map((p) => joinPrefix(project === undefined ? null : project, globRoot(p)));
    }
    case "rspec": {
      const o = parseArgs(args, 0, RSPEC_OPTS);
      return orDot(o.pos.map((p) => p.replace(/\[[^\]]*\]$/, "").replace(/(?::\d+)+$/, "")));
    }
    case "mix": {
      const o = parseArgs(args.slice(1), 0, MIX_OPTS); // args[0] is `test`
      return orDot(o.pos.map((p) => p.replace(/(?::\d+)+$/, "")));
    }
    case "swift": {
      const o = parseArgs(args.slice(1), 0, SWIFT_OPTS); // args[0] is `test`
      return orDot(valsOf(o, "--package-path"));
    }
    case "ctest":
      return orDot(valsOf(parseArgs(args, 0, CTEST_OPTS), "--test-dir"));
    case "bazel":
    case "bazelisk": {
      const roots: string[] = [];
      const testAt = args.indexOf("test"); // startup options (`--opt=value`) come first
      // `--` ends the options; targets after it can start with `-` (an exclusion, which selects nothing).
      const targets = parseArgs(args, testAt + 1, BAZEL_OPTS).pos.filter((t) => !t.startsWith("-"));
      for (const t of targets) {
        if (t.startsWith("@")) return null;
        const pkg = (t.startsWith("//") ? t.slice(2) : t).replace(/:.*$/, "").replace(/(?:^|\/)\.\.\.$/, "");
        roots.push(pkg === "" || pkg.startsWith(":") || !/[\w.-]/.test(pkg) ? "." : pkg);
      }
      return orDot(roots);
    }
    case "phpunit": {
      const o = parseArgs(args, 0, PHPUNIT_OPTS);
      if (o.pos.length > 0) return o.pos.map((p) => dirOfFileRoot(p, [".php"]));
      const config = valsOf(o, "-c", "--configuration")[0];
      return [config === undefined ? "." : dirOfFileRoot(config, [".xml", ".dist"])];
    }
    case "pytest":
    case "py.test":
      return orDot(parseArgs(args, 0, PYTEST_OPTS).pos.map((p) => p.replace(/::.*$/, "")));
    case "go": {
      const o = parseArgs(args, 1, GO_OPTS);
      const roots: string[] = [];
      for (const p of o.pos) {
        const r = goRoot(p);
        if (r === null) return null;
        roots.push(r);
      }
      return orDot(roots);
    }
    case "tsc": {
      const o = parseArgs(args, 0, TSC_OPTS);
      const proj = valsOf(o, "--project", "-p");
      if (proj.length > 0) return proj.map((p) => dirOfFileRoot(p, [".json"]));
      if (o.flags.has("-b") || o.flags.has("--build")) {
        if (o.pos.length > 0) return o.pos.map((p) => dirOfFileRoot(p, [".json"]));
        return ["."];
      }
      return orDot(o.pos);
    }
    case "dotnet": {
      const p = parseArgs(args, 1, DOTNET_OPTS).pos[0];
      return p === undefined ? ["."] : [dirOfFileRoot(p, [".sln", ".csproj", ".fsproj"])];
    }
    case "cargo": {
      const o = parseArgs(args, 1, new Set(["--manifest-path"]));
      const manifests = valsOf(o, "--manifest-path");
      if (manifests.length > 0) return manifests.map((p) => dirOfFileRoot(p, [".toml"]));
      if (args.some((t) => /^(?:-p|--package|--workspace)(?:=|$)/.test(t))) return null;
      return ["."];
    }
    case "mvn":
    case "mvnw": {
      const o = parseArgs(args, 0, new Set(["-f", "--file"]));
      const files = [...valsOf(o, "-f", "--file")];
      for (const t of args) if (t.startsWith("-f=") && t.length > 3) files.push(unquote(t.slice(3)));
      if (files.length > 0) return files.map((p) => dirOfFileRoot(p, [".xml"]));
      if (args.some((t) => /^(?:-pl|-p)(?:=|$)/.test(t))) return null;
      return ["."];
    }
    case "gradle":
    case "gradlew":
      return args.some((t) => /^(?:-pl|-f|-p)(?:=|$)/.test(t)) ? null : ["."];
    case "mypy":
      if (args.some((t) => /^(?:-p|-m|--package|--module)(?:=|$)/.test(t))) return null;
    // falls through
    case "eslint":
    case "ruff":
    case "pyright":
    case "flake8":
    case "pylint":
    case "black":
    case "biome":
    case "shellcheck":
    case "hadolint":
    case "bats":
    case "node": {
      const o = parseArgs(args, 0, LINT_OPTS);
      const pos = tool === "ruff" || tool === "biome" ? o.pos.slice(1) : o.pos;
      return orDot(pos.map(globRoot));
    }
    default:
      return ["."];
  }
}

const REDIRECT_RE = /^(?:\d+|&)?(?:>>?\|?)(?:\S*)$|^(?:\d+|&)?<(?:\S*)$/;

/** Drops shell redirections (`> out`, `2>&1`, `< in`) from a segment's tokens; they are not arguments. */
export function stripRedirects(toks: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i] as string;
    if (!REDIRECT_RE.test(t)) {
      out.push(t);
      continue;
    }
    // A bare operator (`>`, `2>`, `<`) carries its target in the next token.
    if (/^(?:\d+|&)?(?:>>?\|?)$/.test(t) || /^(?:\d+|&)?<$/.test(t)) i++;
  }
  return out;
}

/**
 * Outcome of placing a check command: its roots, the whole project (no scope), or a package selected by name
 * (`unplaced`), which cannot be placed without the file system. `unplaced` lists the selected package names
 * without scope (`@acme/core` gives `core`); an exclusion (`!web`) selects none.
 */
export type PlacedScope = string[] | "whole" | { unplaced: string[] };

/** A package name as written in a filter (`@acme/web`, `web`, `...web`, `web...`, `!web`); not a path or a glob. */
const NAMED_PACKAGE = /^!?(?:\.\.\.)?\^?@?[A-Za-z0-9_][\w.@/-]*(?:\.\.\.)?$/;

/** Package name of a filter value without scope, selectors and ellipses (`@acme/core...` gives `core`); `null` for an exclusion. */
function packageNameOf(value: string): string | null {
  if (value.startsWith("!")) return null;
  const bare = value.replace(/^(?:\.\.\.)?\^?/, "").replace(/(?:\.\.\.)?$/, "");
  const last = bare.slice(bare.lastIndexOf("/") + 1);
  return last === "" ? null : last.toLowerCase();
}

/** Package names a package-manager or turbo segment selects (`--filter @acme/web`, `-w web`), or `null` when it names none. */
function namedPackages(toks: readonly string[]): string[] | null {
  const head = toks[0];
  if (head !== "pnpm" && head !== "npm" && head !== "yarn" && head !== "bun" && head !== "turbo") return null;
  const names: string[] = [];
  let found = false;
  const take = (v: string): void => {
    found = true;
    const n = packageNameOf(v);
    if (n !== null) names.push(n);
  };
  if (head === "yarn" && toks[1] === "workspace" && toks[2] !== undefined) take(toks[2]);
  for (let i = 1; i < toks.length; i++) {
    const t = toks[i] as string;
    if (t === "--") break;
    let value: string | undefined;
    if (t === "--filter" || t === "-F") value = toks[i + 1];
    else if (t.startsWith("--filter=")) value = t.slice("--filter=".length);
    else if (head === "npm" && (t === "-w" || t === "--workspace")) {
      const v = toks[i + 1];
      if (v !== undefined && (!v.includes("/") || v.startsWith("@"))) take(v);
    }
    if (value !== undefined && !/^(?:\.{1,2}\/|\/)/.test(value) && NAMED_PACKAGE.test(value)) take(value);
  }
  return found ? names : null;
}

/**
 * Split on whitespace while keeping a quoted span as one token (quotes stay so `unquote` still works).
 * Inside double quotes `\"` and `\\` are escapes; an unterminated quote takes the rest of the string.
 */
export function quotedTokens(s: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i] as string)) i++;
    if (i >= s.length) break;
    let tok = "";
    let quote: "'" | '"' | null = null;
    while (i < s.length) {
      const c = s[i] as string;
      if (quote === null) {
        if (/\s/.test(c)) break;
        if (c === "'" || c === '"') quote = c;
        tok += c;
        i++;
      } else if (quote === '"' && c === "\\" && (s[i + 1] === '"' || s[i + 1] === "\\")) {
        tok += c + (s[i + 1] as string);
        i += 2;
      } else {
        tok += c;
        i++;
        if (c === quote) quote = null;
      }
    }
    if (tok !== "") out.push(tok);
  }
  return out;
}

/**
 * Like `checkScope`, but tells a root-level run (`"whole"`: a root run, `-r`, a glob, a script, CI) from a
 * check that selects a package by name, which cannot be placed without the file system (`"unplaced"`).
 */
export function placeCheckScope(command: string, repo?: RepoScripts, legacy = false): PlacedScope {
  try {
    if (typeof command !== "string" || command.trim() === "") return "whole";
    let prefix: string | null = null;
    const outerPrefixes: (string | null)[] = [];
    const roots: string[] = [];
    const unplacedNames: string[] = [];
    let unplaced = false;
    for (const seg of splitSegments(stripHeredocs(command))) {
      for (let i = 0; i < seg.opens; i++) outerPrefixes.push(prefix);
      const info = prefixInfo(seg.text);
      const s = normalizeFirstToken(info.stripped);
      const toks = stripRedirects(quotedTokens(s).map(unquote));
      const head = toks[0];
      if (info.container === null && (head === "cd" || head === "pushd")) {
        const arg = toks[1];
        if (arg === undefined || arg === "-" || /^[~$]/.test(arg) || arg.includes("`") || arg.includes("$(")) return "whole";
        const next = collapseDots(joinPrefix(prefix, arg));
        prefix = next === "." ? null : next;
      } else if (matchSegment(seg.text, repo) && info.container !== null) {
        // The command ran in a container: a host `cd` does not apply, and a workdir or project override (or a root that
        // cannot be placed) leaves its scope unknown. It does not prove the container saw the edits.
        const r = info.container.whole ? null : segmentRoots(toks, s);
        if (r === null) return "whole";
        for (const x of r) roots.push(joinPrefix(null, x));
      } else if (matchSegment(seg.text, repo)) {
        const r = segmentRoots(toks, s);
        // A named package adds no root: it covers nothing the other segments do not.
        const names = r === null && !legacy ? namedPackages(toks) : null;
        if (r === null && names === null) {
          // A whole command after `cd <dir>` ran in that dir; keep the prefix as the root.
          if (prefix === null) return "whole";
          roots.push(prefix);
        } else if (names !== null) {
          unplaced = true;
          unplacedNames.push(...names);
        } else if (r !== null) for (const x of r) roots.push(joinPrefix(prefix, x));
      }
      // A `cd` inside `( … )` only affects that subshell: restore the outer prefix when it closes.
      for (let i = 0; i < seg.closes; i++) prefix = outerPrefixes.pop() ?? null;
    }
    if (roots.length === 0) return unplaced ? { unplaced: [...new Set(unplacedNames)] } : "whole";
    return [...new Set(roots)];
  } catch {
    return "whole";
  }
}

/**
 * Where a check command ran, as written: the roots (relative to the working directory unless absolute) of
 * every check segment, with `cd` prefixes applied. `null` when a root cannot be placed (named package
 * filters, `cd` to an unknown directory, scripts, CI) or when the command is not a check.
 */
export function checkScope(command: string, repo?: RepoScripts): string[] | null {
  const placed = placeCheckScope(command, repo, true);
  return Array.isArray(placed) ? placed : null;
}
