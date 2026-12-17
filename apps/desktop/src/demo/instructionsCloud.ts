import { mockIPC } from "@tauri-apps/api/mocks";

/// Imported before anything reads `workspaceCloud`, which decides at load whether it runs in the app: the bridge
/// must already be there. The Cloud service is this page's own, answering `fetch` for the configured address.
const member = new URLSearchParams(location.search).has("member");
const workspace = {
  id: "studio", name: "Matthieu’s workspace", owner: !member, admin: false, plan: "plus", billing: false, expires: 4102444800,
  used: 0, reserved: 0, sources: [], defaultSharing: "private", mySharing: "inherit", invites: [], members: [], machines: [],
  instructions: member ? "Write tests before fixing a bug.\nKeep pull requests small." : "",
  projects: [{ id: "carbon", repo: "carbonhq-labs/ade", name: "carbonhq", creator: "lee", audience: "workspace", users: [], instructions: "" }],
};
export const overview = {
  local: true, agents: {}, plans: [{ id: "plus", name: "Plus", minutes: 0, dollars: 0 }], sizes: [], providers: [], demo: true,
  versions: {}, connections: [], user: { id: "sam", name: "Sam" }, workspaces: [workspace],
};

mockIPC((command) => command === "mac_cloud_session" ? "demo-token" : null);
const realFetch = window.fetch;
window.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.origin !== new URL(import.meta.env.VITE_CARBON_CLOUD_URL ?? "http://localhost:1").origin) return realFetch(input, init);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  console.log("cloud", url.pathname, body);
  if (url.pathname === "/instructions") {
    await new Promise(resolve => setTimeout(resolve, 400));
    if (body.project) workspace.projects.find(p => p.id === body.project)!.instructions = body.text;
    else workspace.instructions = body.text;
    return Response.json({});
  }
  return Response.json(overview);
};
