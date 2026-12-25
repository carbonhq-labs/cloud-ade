import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { stopChild } from "./stopChild.mjs";

afterEach(() => vi.restoreAllMocks());

async function start(onTerm) {
  const child = spawn(process.execPath, ["-e", `process.on("SIGTERM", () => { ${onTerm} }); setInterval(() => {}, 1000); console.log("up")`], { stdio: ["ignore", "pipe", "ignore"] });
  await once(child.stdout, "data");
  return child;
}

it.skipIf(process.platform === "win32")("kills a child that ignores the request to stop, and says so", async () => {
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  const child = await start("");
  await stopChild(child, "Test server", 200);
  expect(child.signalCode).toBe("SIGKILL");
  expect(said.mock.calls).toEqual([[`Test server (PID ${child.pid}) did not stop within 0.2s, so it was killed.`]]);
});

it.skipIf(process.platform === "win32")("lets a child stop by itself, and returns at once for one already gone", async () => {
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  const child = await start("process.exit(3)");
  await stopChild(child, "Test server");
  expect(child.exitCode).toBe(3);
  await stopChild(child, "Test server");
  expect(said).not.toHaveBeenCalled();
});
