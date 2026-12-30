import { mockIPC } from "@tauri-apps/api/mocks";

/// Imported before anything reads `workspaceCloud`, which decides at load whether it runs in the app: the bridge
/// must already be there. A self-run Cloud (`sandbox`) answers `fetch` for the configured address, since a hosted
/// overview is refused on any address but HTTPS.
const member = new URLSearchParams(location.search).has("member");
const offered = (new URLSearchParams(location.search).get("offered") ?? "small,default").split(",");
const workspace = {
  id: "org_01M9QY56CRBHG31CFZ7K4T2W8E", name: "Matthieu’s workspace", owner: !member, admin: false, plan: "plus", billing: false,
  expires: 4102444800, used: 0, reserved: 0, sources: [], defaultSharing: "workspace", mySharing: "inherit", invites: [],
  members: [], machines: [], projects: [], logo: null as string | null, privateWork: true, machineSize: null as string | null,
  workflow: { prefix: "ISS", states: ["Open", "In progress", "Done"], labels: [] },
};
const overview = {
  local: false, agents: {}, plans: [{ id: "plus", name: "Plus", minutes: 0, dollars: 0 }],
  sizes: [{ id: "small", cpu: 1, ram: 4, weight: 1, plan: "plus" }, { id: "default", cpu: 2, ram: 8, weight: 2, plan: "plus" },
    { id: "large", cpu: 4, ram: 16, weight: 4, plan: "plus" }, { id: "xlarge", cpu: 8, ram: 32, weight: 12, plan: "pro" }]
    .map(s => ({ ...s, available: offered.includes(s.id) })),
  providers: [], demo: false,
  versions: {}, connections: [], user: { id: "sam", name: "Sam" }, workspaces: [workspace],
  sandbox: { enrollment: false, checkout: false },
};

mockIPC((command) => command === "mac_cloud_session" ? "demo-token" : null);
const realFetch = window.fetch;
window.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.origin !== new URL(import.meta.env.VITE_CARBON_CLOUD_URL ?? "http://localhost:1").origin) return realFetch(input, init);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  console.log("cloud", url.pathname, body);
  if (url.pathname === "/organization") {
    await new Promise(resolve => setTimeout(resolve, 300));
    const { workspace: _, prefix, sharing, ...rest } = body;
    if (prefix !== undefined) workspace.workflow.prefix = prefix ? prefix.toUpperCase() : "ISS";
    if (sharing) workspace.defaultSharing = sharing;
    Object.assign(workspace, rest);
    return Response.json({});
  }
  if (url.pathname === "/deleteWorkspace") return Response.json({ message: "Demo: deletion is not carried out." }, { status: 409 });
  return Response.json(overview);
};
