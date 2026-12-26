import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { delimiter, dirname } from "node:path";

// Homebrew can expose rustup without putting its cargo and clippy proxies on PATH.
const cargo = spawnSync("rustup", ["which", "cargo"], { encoding: "utf8" });
if (cargo.status === 0) process.env.PATH += delimiter + dirname(cargo.stdout.trim());

const crates = {
  proto: ["crates/carbon-proto", "--all-features"],
  cli: ["apps/cli"],
  // The build that proves the core never names Tauri.
  serve: ["apps/desktop/src-tauri", "--no-default-features", "--features", "serve"],
  desktop: ["apps/desktop/src-tauri"],
};

const deny = [
  "unused_must_use",
  "clippy::correctness",
  "clippy::await_holding_lock",
  "clippy::await_holding_refcell_ref",
  "clippy::let_underscore_future",
  "clippy::arc_with_non_send_sync",
  "clippy::zombie_processes",
  "clippy::suspicious_command_arg_space",
  "clippy::suspicious_open_options",
  "clippy::ineffective_open_options",
  "clippy::join_absolute_paths",
  "clippy::lines_filter_map_ok",
  "clippy::suspicious_map",
  "clippy::overly_complex_bool_expr",
];

const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(crates);
for (const name of names) {
  if (!Object.hasOwn(crates, name)) throw new Error(`Unknown crate ${name}. Pick from: ${Object.keys(crates).join(", ")}`);
}
const failed = names.filter((name) => {
  const [dir, ...features] = crates[name];
  console.log(`Clippy: ${name}`);
  const run = spawnSync("cargo", ["clippy", "--locked", "--all-targets", "--no-deps", "--message-format=short", ...features,
    "--", "-A", "clippy::all", ...deny.map(rule => `-D${rule}`)], {
    cwd: fileURLToPath(new URL(`../../${dir}`, import.meta.url)), stdio: "inherit",
  });
  if (run.error) throw new Error(`Could not run cargo. Is ~/.cargo/bin on PATH? ${run.error.message}`);
  return run.status !== 0;
});
if (failed.length) console.error(`Clippy failed: ${failed.join(", ")}`);
process.exitCode = failed.length ? 1 : 0;
