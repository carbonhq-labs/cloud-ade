import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative, resolve } from "node:path";

process.chdir(resolve(import.meta.dirname, "../.."));
process.env.PATH = resolve("tools/lint/node_modules/.bin") + delimiter + process.env.PATH;
const read = file => readFileSync(file, "utf8");
const baseline = "tools/lint/baseline.txt";
const known = read(baseline).split(/\r?\n/).filter(Boolean);
const matched = [];
const sources = new Map();

// Match each finding once. Moving a block down a line should not change its identity.
function check({ filename, code, message, labels }, file) {
  const path = relative(process.cwd(), file).replaceAll("\\", "/");
  if (!sources.has(filename)) sources.set(filename, read(filename).split("\n"));
  const lines = sources.get(filename);
  const context = labels.map(({ span }) => lines[span.line - 1]?.trim());
  const hash = createHash("sha256").update(JSON.stringify([message, context])).digest("hex").slice(0, 16);
  const key = `${path} ${code} ${hash}`;
  const index = known.indexOf(key);
  if (index >= 0) {
    known.splice(index, 1);
    matched.push(key);
    return;
  }
  const span = labels[0]?.span;
  console.error(`${path}:${span?.line ?? 1}:${span?.column ?? 1} ${code ?? "parse error"} ${message}`);
  process.exitCode = 1;
}

// These two fragments only parse once Rust supplies their surrounding code.
const temp = mkdtempSync(join(tmpdir(), "carbon-oxlint-"));
try {
  const pi = "apps/desktop/src-tauri/src/mcp/pi.mjs";
  const form = "apps/desktop/src-tauri/src/browser/secret_form.js";
  writeFileSync(join(temp, "pi.mjs"), read(pi).replace("/* CARBON_SERVERS */", "[]"));
  writeFileSync(join(temp, "secret_form.js"), "export default " + read(form));
  const run = spawnSync(process.execPath, [
    "tools/lint/node_modules/oxlint/bin/oxlint", "--format", "json", ".", temp,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 32 * 1024 * 1024 });
  if (run.error) throw run.error;
  if (![0, 1].includes(run.status) || !run.stdout.trimStart().startsWith("{")) {
    throw Error(run.stdout || "Oxlint produced no report");
  }
  const report = JSON.parse(run.stdout);
  if (!report.number_of_files || (run.status && !report.diagnostics.length)) throw Error("Oxlint failed");
  for (const diagnostic of report.diagnostics) {
    const file = resolve(diagnostic.filename);
    check(diagnostic, file === join(temp, "pi.mjs") ? pi : file === join(temp, "secret_form.js") ? form : file);
  }
  console.log(`Oxlint checked ${report.number_of_files} files. ${matched.length} known findings, ${report.diagnostics.length - matched.length} new.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}

if (known.length && !process.exitCode) {
  if (process.argv.includes("--prune")) {
    writeFileSync(baseline, matched.sort().join("\n") + "\n");
  } else {
    console.error(`Run pnpm lint:js --prune to remove ${known.length} resolved findings.`);
    process.exitCode = 1;
  }
}
