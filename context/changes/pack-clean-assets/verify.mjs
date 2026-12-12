import { spawnSync } from 'node:child_process';
import console from 'node:console';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

// Run from the repository root. All temporary files and the isolated cache are new.
const root = resolve(import.meta.dirname, '../../..');
process.chdir(root);
const evidence = mkdtempSync(join(tmpdir(), 'pack-clean-assets-'));
const cache = join(evidence, 'turbo-cache');
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const failures = [];
let sequence = 0;
function run(label, command, args) {
  const start = performance.now();
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
  const seconds = ((performance.now() - start) / 1000).toFixed(3);
  writeFileSync(join(evidence, `${String(++sequence).padStart(2, '0')}-${label}.log`), (result.stdout ?? '') + (result.stderr ?? ''));
  if (result.error || result.status !== 0) throw new Error(`${label} failed: ${result.error?.message ?? result.status}; see ${evidence}`);
  console.log(`${label}: ${seconds}s`);
  return result.stdout;
}
function build(label, extra = []) {
  return run(label, pnpm, ['build', '--cache-dir', cache, ...extra]);
}
function walk(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? walk(join(dir, entry.name), name) : [name];
  }).sort();
}
function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function pack(label) {
  const dir = join(evidence, label);
  mkdirSync(dir);
  run(`${label}-pack`, pnpm, ['--filter', 'lgtm-review', 'pack', '--pack-destination', dir]);
  const archive = join(dir, readdirSync(dir).find((name) => name.endsWith('.tgz')));
  const unpacked = join(dir, 'unpacked');
  mkdirSync(unpacked);
  run(`${label}-unpack`, 'tar', ['-xzf', archive, '-C', unpacked]);
  const entries = walk(unpacked);
  return { entries, hashes: entries.map((name) => digest(readFileSync(join(unpacked, name)))), archiveHash: digest(readFileSync(archive)) };
}
function compare(label, baseline, actual, markers) {
  const clean = markers.every((path) => !existsSync(path));
  const same = JSON.stringify(baseline.entries) === JSON.stringify(actual.entries) && JSON.stringify(baseline.hashes) === JSON.stringify(actual.hashes);
  const archiveSame = baseline.archiveHash === actual.archiveHash;
  const passed = clean && same && archiveSame && actual.entries.length === 7;
  console.log(`${label}: ${passed ? 'PASS' : 'FAIL'} markersAbsent=${clean} entriesAndBytesEqual=${same} tarSha256Equal=${archiveSame} entries=${actual.entries.length}`);
  if (!passed) failures.push(label);
}
function checkOutputPath(path) {
  const relative = path.slice(root.length + 1).split('/');
  let current = root;
  for (const component of relative) {
    current = join(current, component);
    let stat;
    try { stat = lstatSync(current); } catch (error) {
      if (error.code === 'ENOENT') break;
      throw error;
    }
    if (!stat.isDirectory()) throw new Error(`Unsafe output path: ${current}`);
  }
}
function plant() {
  const marker = `pack-clean-${randomUUID()}.js`;
  const paths = [join(root, 'packages/web/dist/assets', marker), join(root, 'packages/cli/dist/web/assets', marker)];
  for (const path of paths) {
    checkOutputPath(path.slice(0, path.lastIndexOf('/')));
    writeFileSync(path, `/* ${basename(path)} */\n`, { flag: 'wx' });
  }
  return paths;
}
for (const path of ['packages/web/dist/assets', 'packages/cli/dist/web/assets']) checkOutputPath(join(root, path));
console.log(`Evidence: ${evidence}`);
build('baseline-clean', ['--force']);
const baseline = pack('baseline');
console.log(`baseline: entries=${baseline.entries.length} sha256=${baseline.archiveHash}`);
build('seed');
const hitMarkers = plant();
const hitLog = build('cli-hit');
if (!hitLog.includes('@lgtm/core:build: cache hit')) failures.push('core-cache');
console.log(`cli-hit cache: ${hitLog.split('\n').filter((line) => /cache (hit|miss|bypass)/.test(line)).join(' | ')}`);
compare('cli-hit', baseline, pack('cli-hit'), hitMarkers);
// With the fix web is never restored from cache, so this web-hit path only exercises a restore on the base b76f739.
build('control-clean', ['--force']);
build('control-seed');
const controlMarkers = plant();
const controlLog = build('control-ordinary');
console.log(`control-ordinary cache: ${controlLog.split('\n').filter((line) => /cache (hit|miss|bypass)/.test(line)).join(' | ')}`);
run('control-cli-rebuild', pnpm, ['--filter', 'lgtm-review', 'build']);
compare('web-hit-cli-rebuild', baseline, pack('web-hit-cli-rebuild'), controlMarkers);
console.log('Direct pack without a preceding build is outside this fix.');
if (failures.length) process.exitCode = 1;
