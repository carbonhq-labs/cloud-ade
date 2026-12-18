// The canvas benchmark's build (#839): the real app with scripts/canvas-bench's in-page driver
// put in ahead of its entry, plus the browser demo. Built in production mode, since React's
// development build is several times slower and hides what the release app pays.
//   node scripts/canvas-bench/run.mjs   (builds, launches the app and drives it)
// VITE_CANVAS_BENCH_SINK names the runner's local server; without it the driver stays idle.
import { mergeConfig, type Plugin } from "vite";
import base from "./vite.config";

const inject: Plugin = {
  name: "canvas-bench-agent",
  // "pre", so the build bundles the tag like any script the page names; later it would ship as a raw .ts path.
  transformIndexHtml: {
    order: "pre",
    handler: (html, ctx) =>
      ctx.filename.endsWith("/index.html")
        ? { html, tags: [{ tag: "script", attrs: { type: "module", src: "/src/bench/agent.ts" }, injectTo: "head-prepend" }] }
        : html,
  },
};

export default async (env: { command: "build" | "serve"; mode: string }) =>
  mergeConfig(await (base as (e: typeof env) => Promise<object>)(env), {
    plugins: [inject],
    build: { target: "esnext", minify: false, outDir: "/private/tmp/canvas-bench/dist", emptyOutDir: true, rollupOptions: { input: ["index.html", "demo/canvas-bench.html"] } },
  });
