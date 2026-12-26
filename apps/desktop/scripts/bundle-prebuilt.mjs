#!/usr/bin/env node
// tauri-action's `tauriScript`: it always runs `build`, and the release has
// already compiled one slice per runner. Bundles those instead of compiling.
import { spawnSync } from "node:child_process";

const [command, ...args] = process.argv.slice(2);
const { status } = spawnSync("pnpm", ["tauri", command === "build" ? "bundle" : command, ...args], {
  stdio: "inherit",
});
process.exit(status ?? 1);
