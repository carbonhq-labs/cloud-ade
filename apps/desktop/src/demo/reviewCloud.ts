import { mockIPC } from "@tauri-apps/api/mocks";

/// Imported before anything reads `workspaceCloud`, which decides at load whether it runs in the app. The Cloud
/// service is this page's own: `/reviewSettings` and `/reviewRules` keep their state in the page until reload.
const params = new URLSearchParams(location.search);
const member = params.has("member");
const projects = [
  { id: "web", repo: "carbonhq-labs/web", name: "web", creator: "sam", audience: "private", users: [], setupVersion: 0 },
  { id: "api", repo: "carbonhq-labs/api", name: "api", creator: "sam", audience: "private", users: [], setupVersion: 0 },
];
const workspace = {
  id: "studio", name: "Matthieu’s workspace", owner: !member, admin: false, plan: "plus", billing: false, expires: 4102444800,
  used: 0, reserved: 0, sources: [], defaultSharing: "private", mySharing: "inherit", invites: [], members: [], machines: [],
  instructions: "", projects,
};
const overview = {
  local: false, compute: true, codeReviews: true, checkoutReviews: true, projectSetup: true, agents: {}, providers: [], demo: false,
  plans: [{ id: "plus", name: "Plus", minutes: 0, dollars: 0 }], sizes: [{ id: "default", cpu: 2, ram: 8, weight: 2 }],
  versions: { github: "gh-1" }, connections: ["github"], user: { id: "sam", name: "Sam" }, workspaces: [workspace],
};
const model = { harness: "fx", provider: "vercel", model: "openai/gpt-6.2-sol", effort: "medium", connected: !params.has("nokey") };
const settings = new Map<string, Record<string, unknown>>(projects.map(p => [p.id, {
  enabled: false, mode: "off", threshold: "medium", investigate: false, cap: 5, guides: true, history: [], findings: [],
}]));
let rules: Record<string, unknown>[] = params.has("empty") ? [] : [
  { id: "r1", kind: "filter", project: null, conditions: [{ field: "label", op: "any", values: ["skip-review", "wip"] }], author: "Lee", enabled: true },
  { id: "r2", kind: "filter", project: "web", conditions: [{ field: "head", op: "any", values: ["dependabot/*"] },
    { field: "author", op: "any", values: ["dependabot"] }], author: "Sam", enabled: true },
  { id: "r3", kind: "ignore", project: null, patterns: ["*.lock", "docs/**", "vendor/"], author: "Lee", enabled: true },
  { id: "r4", kind: "instruction", project: null, text: "Flag money handled as floating point.", author: "Lee", enabled: true },
  { id: "r5", kind: "instruction", project: "api", text: "Every new endpoint needs an authorization check and a test that proves it.", author: "Sam", enabled: false },
];

function listed() {
  return { workspaceRules: !member, rules: rules.map(rule => ({ ...rule, repo: projects.find(p => p.id === rule.project)?.repo ?? null,
    editable: rule.project ? true : !member })) };
}

mockIPC(command => command === "mac_cloud_session" ? "demo-token" : null);
const realFetch = window.fetch;
window.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.origin !== new URL(import.meta.env.VITE_CARBON_CLOUD_URL ?? "http://localhost:1").origin) return realFetch(input, init);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  console.log("cloud", url.pathname, body);
  await new Promise(resolve => setTimeout(resolve, 250));
  if (url.pathname === "/reviewSettings") {
    const current = settings.get(body.project)!;
    if (typeof body.guides === "boolean" && body.enabled === undefined) current.guides = body.guides;
    if (body.enabled !== undefined) Object.assign(current, { enabled: body.enabled, mode: body.enabled ? body.mode : "off",
      cap: body.cap ?? current.cap, threshold: body.threshold ?? current.threshold, investigate: body.investigate ?? current.investigate });
    return Response.json({ ...current, model, expectedSetup: 0 });
  }
  if (url.pathname === "/reviewRules") {
    if (body.add) {
      if (body.add.project === null && member) return Response.json({ message: "Only workspace owners and admins can add rules for every repository." }, { status: 403 });
      rules.push({ ...body.add, id: crypto.randomUUID(), author: "Sam", enabled: true });
    }
    if (body.remove) rules = rules.filter(rule => rule.id !== body.remove);
    if (body.enable) rules = rules.map(rule => rule.id === body.enable ? { ...rule, enabled: body.enabled } : rule);
    return Response.json(listed());
  }
  return Response.json(overview);
};
