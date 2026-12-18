import { mockIPC } from "@tauri-apps/api/mocks";

/// Imported before anything reads `workspaceCloud`, which decides at load whether it runs in the app. The Cloud service
/// is this page's own: a hosted one whose worker queue answers at once and whose DNS publishes every record but
/// `nodns.test`'s. `?verified` seeds carbonhq.sh verified, `?missing` seeds it verified with its record gone, `?lapsed` seeds it lapsed beside a pending domain past its week, and
/// `?member` opens the page as a member, who sees no domains.
const query = new URLSearchParams(location.search);
const member = query.has("member");
const at = Math.floor(Date.now() / 1000);
type Domain = { domain: string; host: string; type: "TXT"; value: string; created: number; verified: number | null;
  checked: number | null; missing: number | null };
const make = (domain: string, verified: number | null = null, missing: number | null = null): Domain => ({
  domain, host: "_carbon-verification." + domain, type: "TXT", created: at - 3600, verified, checked: verified, missing,
  value: "carbon-domain-verification=" + [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join(""),
});
const domains: Domain[] = query.has("verified") ? [make("carbonhq.sh", at - 86400)]
  : query.has("missing") ? [make("carbonhq.sh", at - 30 * 86400, at - 2 * 86400)]
  : query.has("lapsed") ? [make("carbonhq.sh", null, at - 9 * 86400), { ...make("old.example"), created: at - 9 * 86400 }] : [];
const workspace = {
  id: "studio", name: "Matthieu’s workspace", owner: !member, admin: false, plan: "plus", billing: false, expires: 4102444800,
  used: 0, reserved: 0, sources: [], defaultSharing: "private", mySharing: "inherit", invites: [], members: [], machines: [],
  projects: [], get domains() { return member ? undefined : domains; },
};
const overview = {
  hosted: { enrollment: false, checkout: false, setup: false }, privateTasks: true, workflows: true,
  local: false, agents: {}, plans: [{ id: "plus", name: "Plus", minutes: 0, dollars: 0 }], sizes: [], providers: [], demo: true,
  versions: {}, connections: [], user: { id: "matthieu", name: "Matthieu" }, workspaces: [workspace],
};

const results = new Map<string, { state: string; status: number; result?: unknown }>();
function run(action: string, domain: string) {
  const row = domains.find(d => d.domain === domain);
  if (action === "domainAdd") {
    if (row) return { state: "failed", status: 409 };
    const added = make(domain);
    domains.push(added);
    return { state: "succeeded", status: 200, result: added };
  }
  if (!row) return { state: "failed", status: 404 };
  if (action === "domainRemove") {
    domains.splice(domains.indexOf(row), 1);
    return { state: "succeeded", status: 200, result: {} };
  }
  if (domain === "nodns.test") return { state: "failed", status: 409 };
  Object.assign(row, { verified: row.verified ?? Math.floor(Date.now() / 1000), checked: Math.floor(Date.now() / 1000), missing: null });
  return { state: "succeeded", status: 200, result: row };
}

mockIPC(command => command === "mac_cloud_session" ? "demo-token" : null);
const realFetch = window.fetch;
window.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.origin !== new URL(import.meta.env.VITE_CARBON_CLOUD_URL ?? "http://localhost:1").origin) return realFetch(input, init);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (url.pathname === "/workflows/submit") {
    await new Promise(resolve => setTimeout(resolve, 500));
    results.set(body.requestId, run(body.action, body.data.domain));
    return Response.json(results.get(body.requestId));
  }
  if (url.pathname === "/workflows/receipt") return Response.json(results.get(body.requestId));
  return Response.json(overview);
};
