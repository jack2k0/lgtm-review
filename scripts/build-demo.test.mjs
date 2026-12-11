import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const fresh = "<html>2026-03-02</html>";
const stale = "<html>stale</html>";

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "lgtm-demo-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = join(root, "scripts", "build-demo.mjs");
  const artifact = join(root, "docs", "demo", "index.html");
  const cli = join(root, "packages", "cli", "dist", "cli.js");
  const encoder = join(root, "packages", "core", "dist", "node", "index.js");
  const physicalTemp = join(root, "temp with space_and_underscore");
  const tempAlias = join(root, "logical_tmp");
  for (const dir of [dirname(script), dirname(cli), dirname(encoder), physicalTemp]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, "package.json"), '{"type":"module"}\n');
  symlinkSync(physicalTemp, tempAlias, "dir");
  copyFileSync(new URL("./build-demo.mjs", import.meta.url), script);
  writeFileSync(encoder, `
    import { join } from "node:path";
    export const projectDirFor = (dir, projects) => join(projects, dir.replaceAll(/[^a-zA-Z0-9-]/g, "-"));
  `);
  writeFileSync(cli, `
    import assert from "node:assert/strict";
    import { existsSync, realpathSync, writeFileSync } from "node:fs";
    import { dirname, join } from "node:path";
    import { projectDirFor } from "../../core/dist/node/index.js";
    const arg = (flag) => process.argv[process.argv.indexOf(flag) + 1];
    const repo = arg("--dir");
    const projects = arg("--projects-dir");
    const session = join(projectDirFor(repo, projects), "demo0000-0000-4000-8000-000000000001.jsonl");
    assert.ok(existsSync(session));
    assert.equal(process.env.SOURCE_DATE_EPOCH, "1772442000");
    if (process.env.DEMO_TEST_PHYSICAL === "1") {
      assert.equal(repo, realpathSync(repo));
      assert.equal(projects, realpathSync(projects));
      assert.equal(dirname(dirname(repo)), realpathSync(process.env.TMPDIR));
    }
    const render = process.env.DEMO_TEST_RENDER;
    const html = render === "private" ? dirname(repo) : ${JSON.stringify(fresh)};
    writeFileSync(arg("--out"), html);
    if (render === "fail") process.exit(1);
  `);

  return {
    artifact,
    physicalTemp,
    run(args, env = {}) {
      return spawnSync(process.execPath, [script, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          TMPDIR: tempAlias,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          SOURCE_DATE_EPOCH: "1",
          TZ: "Pacific/Honolulu",
          ...env,
        },
      });
    },
    writeArtifact(html) {
      mkdirSync(dirname(artifact), { recursive: true });
      writeFileSync(artifact, html);
      utimesSync(artifact, 123, 123);
      return statSync(artifact).mtimeMs;
    },
  };
}

test("checking stale demo bytes fails without replacing the artifact", (t) => {
  const { artifact, run, writeArtifact } = fixture(t);
  const mtime = writeArtifact(stale);

  const result = run(["--check"]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /stale.*pnpm demo/);
  assert.equal(readFileSync(artifact, "utf8"), stale);
  assert.equal(statSync(artifact).mtimeMs, mtime);
});

test("checking matching bytes uses the physical temp path and leaves the artifact untouched", (t) => {
  const { artifact, run, writeArtifact } = fixture(t);
  const mtime = writeArtifact(fresh);

  const result = run(["--check"], { DEMO_TEST_PHYSICAL: "1" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /up to date/);
  assert.equal(readFileSync(artifact, "utf8"), fresh);
  assert.equal(statSync(artifact).mtimeMs, mtime);
});

test("checking a missing artifact leaves the output directory absent", (t) => {
  const { artifact, run } = fixture(t);

  const result = run(["--check"]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /missing.*pnpm demo/);
  assert.equal(existsSync(dirname(artifact)), false);
});

test("private or failed renders leave the artifact untouched in either mode", (t) => {
  const { artifact, physicalTemp, run, writeArtifact } = fixture(t);
  const mtime = writeArtifact(stale);

  for (const args of [[], ["--check"]]) {
    const privateRender = run(args, { DEMO_TEST_RENDER: "private" });
    assert.equal(privateRender.status, 1, privateRender.stderr);
    assert.match(privateRender.stderr, /private path/);
    assert.equal(privateRender.stderr.includes(physicalTemp), false);
    assert.equal(readFileSync(artifact, "utf8"), stale);
    assert.equal(statSync(artifact).mtimeMs, mtime);

    const failedRender = run(args, { DEMO_TEST_RENDER: "fail" });
    assert.equal(failedRender.status, 1, failedRender.stderr);
    assert.equal(readFileSync(artifact, "utf8"), stale);
    assert.equal(statSync(artifact).mtimeMs, mtime);
  }
});

test("checking isolates the synthetic Git repo from the caller’s Git environment", (t) => {
  const { artifact, run, writeArtifact } = fixture(t);
  const externalGitDir = join(dirname(artifact), "unrelated-git");
  const externalIndex = join(dirname(artifact), "unrelated-index");
  const mtime = writeArtifact(fresh);

  const result = run(["--check"], {
    GIT_DIR: externalGitDir,
    GIT_WORK_TREE: dirname(artifact),
    GIT_INDEX_FILE: externalIndex,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(externalGitDir), false);
  assert.equal(existsSync(externalIndex), false);
  assert.equal(statSync(artifact).mtimeMs, mtime);
});

test("regeneration publishes fresh bytes after validation", (t) => {
  const { artifact, run, writeArtifact } = fixture(t);
  writeArtifact(stale);

  const result = run([]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(artifact, "utf8"), fresh);
});
