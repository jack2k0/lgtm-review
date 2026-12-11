import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inspect } from "node:util";

const checkout = process.cwd();
const packages = {
  core: ["analyze.ts", "parse.ts", "shell-edits.ts", "redact.ts"],
  cli: ["security.ts"],
};

function fail(path, reason) {
  console.error(`${path}: ${reason}`);
  process.exitCode = 1;
}

function readReport(path) {
  let contents;
  try {
    contents = readFileSync(resolve(checkout, path), "utf8");
  } catch (error) {
    fail(path, `cannot read report (${error.code})`);
    return null;
  }

  let report;
  try {
    report = JSON.parse(contents);
  } catch {
    fail(path, "invalid JSON");
    return null;
  }

  if (report === null || typeof report !== "object" || Array.isArray(report)) {
    fail(path, "expected a coverage summary object");
    return null;
  }
  return report;
}

function checkTarget(path, entries) {
  const target = resolve(checkout, path);
  const matches = entries.filter(([key]) => key === target);
  if (matches.length !== 1) {
    fail(path, matches.length === 0 ? "missing file entry" : "ambiguous file entry");
    return;
  }

  const { covered, total } = matches[0][1]?.branches ?? {};
  if (!Number.isSafeInteger(covered) || !Number.isSafeInteger(total) ||
      total <= 0 || covered < 0 || covered > total) {
    fail(path, `invalid branch counts (${inspect(covered)}/${inspect(total)})`);
    return;
  }

  // The counts are safe integers, but the products may exceed that range.
  const ratio = `${covered}/${total}`;
  if (BigInt(covered) * 10n < BigInt(total) * 9n) {
    fail(path, `${ratio} branches covered (requires at least 90%)`);
    return;
  }
  console.log(`${path}: ${ratio} branches covered`);
}

for (const [name, files] of Object.entries(packages)) {
  const directory = `packages/${name}`;
  const report = readReport(`${directory}/coverage/coverage-summary.json`);
  if (report === null) continue;
  const entries = Object.entries(report).map(([key, coverage]) => [resolve(checkout, key), coverage]);
  for (const file of files) checkTarget(`${directory}/src/${file}`, entries);
}
