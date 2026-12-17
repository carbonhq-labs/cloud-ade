import { createRoot } from "react-dom/client";
import ReviewRepositories from "@/components/settings/ReviewRepositories";
import type { Settings } from "@/components/settings/Reviews";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { Overview, Workspace } from "@/lib/workspaceCloud";
import "../App.css";
import "@/components/settings/settings.css";

// `?empty` starts with no repository reviewed, `?hosted` takes the read-only GitHub path.
// Needs `VITE_CARBON_CLOUD_URL` set (any http://localhost address): `request` refuses to run without one, and
// every call to it is answered below.
const params = new URLSearchParams(location.search);
const hosted = params.has("hosted");
const user = { id: "owner", name: "Matthieu", email: "owner@example.test" };
const repos = ["carbonhq-labs/ade", "carbonhq-labs/cloud-ade", "carbonhq-labs/carbon-cloud-rehearsal", "matthieu-pm/dotfiles"];
const projects = repos.map((repo, i) => ({ id: "p" + i, repo, creator: user.id, setupVersion: 1, audience: "private", branch: "main" }));
const w = { id: "studio", name: "Matthieu’s workspace", plan: "plus", owner: true, projects } as unknown as Workspace;
const overview = { user, agents: { claude_code: ["anthropic"] }, connections: ["github", "anthropic"], projectSetup: true,
  sizes: [{ id: "default", cpu: 2, ram: 8, weight: 2 }], compute: true, local: false, demo: false, plans: [], workspaces: [w],
  providers: [], versions: { github: "g", anthropic: "a" }, hosted: false } as unknown as Overview;
if (hosted) Object.assign(overview, { hosted: true, privateWorkflows: true });

const people = { own: false, login: "matthieu-pm" };
const store: Record<string, Settings> = Object.fromEntries(projects.map((p, i) => [p.id, {
  enabled: !params.has("empty") && i !== 1, mode: params.has("empty") || i === 1 ? "off" : i === 3 ? "once" : "always",
  threshold: "medium", investigate: false, cap: 5, harness: "claude_code", provider: "anthropic", expectedSetup: 1,
  status: i === 3, forks: i !== 2, approve: i === 3 ? { enabled: true, threshold: "medium", exclude: ["docs/**"] } : undefined,
  history: i === 0 ? [{ id: "r1", pr: 42, sha: "a1b2c3d4", state: "Published", started: Date.now() / 1000 - 3600,
    url: "https://github.com/carbonhq-labs/ade/pull/42" }] : [], findings: [],
}]));

function answer(data: Record<string, unknown>) {
  if (data.own !== undefined && !data.project) return Object.assign(people, { own: data.own });
  const s = store[data.project as string];
  const options = data.options as Partial<Settings> | undefined;
  if (options) Object.assign(s, options);
  if (data.enabled === false) Object.assign(s, { enabled: false, mode: "off" });
  if (data.enabled === true) Object.assign(s, { enabled: true, mode: data.mode, threshold: data.threshold ?? s.threshold, cap: data.cap });
  return { ...structuredClone(s), ...people };
}

const receipts = new Map<string, unknown>();
const realFetch = window.fetch;
window.fetch = async (input, init) => {
  const url = String(input);
  if (!url.startsWith(import.meta.env.VITE_CARBON_CLOUD_URL ?? "\0")) return realFetch(input, init);
  await new Promise(resolve => setTimeout(resolve, 250));
  const body = JSON.parse(String(init?.body ?? "{}"));
  if (url.endsWith("/workflows/submit")) receipts.set(body.requestId, answer(body.data));
  if (url.includes("/workflows/")) return Response.json({ state: "succeeded", status: 200, result: receipts.get(body.requestId) });
  return Response.json(answer(body));
};

createRoot(document.getElementById("root")!).render(<TooltipProvider>
  <DemoThemeBar />
  <main className="settings-scroll h-dvh bg-background text-foreground">
    <div className="settings-page" data-page="reviewRepositories">
      <header className="settings-heading">
        <h1>Repositories</h1>
        <p className="text-ui text-muted-foreground">Where Carbon reviews pull requests</p>
      </header>
      <div className="settings-body"><ReviewRepositories w={w} overview={overview} /></div>
    </div>
  </main>
</TooltipProvider>);
