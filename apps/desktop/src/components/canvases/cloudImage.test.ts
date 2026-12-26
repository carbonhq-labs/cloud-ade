import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

it("loads in plain Node from the canvas files Carbon Cloud's image gets", ({ onTestFinished }) => {
  const root = fileURLToPath(new URL("../../../../../", import.meta.url));
  const allowed = readFileSync(join(root, "apps/cloud/cloudflare/image/Dockerfile.dockerignore"), "utf8");
  const files = [...allowed.matchAll(/^!(apps\/desktop\/.+)$/gm)].map((line) => line[1]);
  const image = mkdtempSync(join(tmpdir(), "cloud-image-"));
  onTestFinished(() => rmSync(image, { recursive: true, force: true }));
  for (const file of [...files, "package.json"]) cpSync(join(root, file), join(image, file));
  const model = pathToFileURL(join(image, "apps/desktop/src/components/canvases/model.js")).href;
  const script = `const { readDocument } = await import(${JSON.stringify(model)}); console.log(typeof readDocument);`;
  expect(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" })).toBe("function\n");
});
