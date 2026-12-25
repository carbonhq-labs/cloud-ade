import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve: (specifier, context, next) =>
    next(specifier.startsWith("@/") ? new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href : specifier, context),
});
process.chdir(new URL("..", import.meta.url).pathname);

const { FEATURES, featureHref } = await import("../src/lib/features.ts");
const { default: sitemap } = await import("../src/app/sitemap.ts");

test("lists the seven features in nav order, each with a line of its own", () => {
  assert.deepEqual(FEATURES.map(featureHref), [
    "/features/threads", "/features/atoms", "/features/board", "/features/spaces",
    "/features/design", "/features/automations", "/features/issues",
  ]);
  assert.equal(new Set(FEATURES.map(({ line }) => line)).size, 7);
});

test("keeps the feature stubs and the nav preview out of the sitemap", () => {
  assert.ok(existsSync("src/app/features/[name]/page.tsx") && existsSync("src/app/preview/nav/page.tsx"));
  const paths = sitemap().map(({ url }) => new URL(url).pathname);
  assert.ok(paths.includes("/roadmap"));
  assert.deepEqual(paths.filter((path) => /^\/(features|preview)/.test(path)), []);
});
