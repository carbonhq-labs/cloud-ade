import { mockIPC } from "@tauri-apps/api/mocks";

/// Imported before anything reads `workspaceCloud`, like `organizationCloud`: a self-run Cloud that answers `fetch`.
const as = new URLSearchParams(location.search).get("as") ?? "owner";
const people = [
  { id: "owner", name: "Sam Rivers", email: "sam@example.test", owner: true, joined: 1767225600, used: 74_000, limit: null },
  { id: "admin", name: "Lin Park", email: "lin@example.test", owner: false, role: "admin", joined: 1769904000, used: 12_060, limit: null },
  { id: "member", name: "Pat Moreau", email: "pat@example.test", owner: false, role: "member", joined: 1772323200, used: 72_000, limit: 1200 as number | null },
  { id: "new", name: "Ada Okafor", email: "ada.with.a.long.address@example.test", owner: false, role: "member", joined: 1798761600, used: 0, limit: null },
];
const manager = as !== "member";
const workspace = {
  id: "studio", name: "Studio", owner: as === "owner", admin: manager, plan: "plus", billing: false, expires: 1801526400, used: 158_060, reserved: 158_060,
  sources: [], defaultSharing: "private", mySharing: "inherit", invites: [], machines: [], projects: [],
  get members() { return manager ? people : people.map(({ used: _used, limit: _limit, ...m }) => m); },
};
const me = people.find(p => p.id === as)!;
const overview = { local: false, demo: false, agents: {}, providers: [], versions: {}, connections: [], sizes: [],
  plans: [{ id: "plus", name: "Plus", minutes: 10000, dollars: 15 }], user: { id: me.id, name: me.name }, workspaces: [workspace] };

mockIPC(command => command === "cloud_session" ? "demo-token" : null);
const realFetch = window.fetch;
window.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.origin !== new URL(import.meta.env.VITE_CARBON_CLOUD_URL ?? "http://localhost:1").origin) return realFetch(input, init);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (url.pathname === "/memberLimit") {
    await new Promise(resolve => setTimeout(resolve, 300));
    if (body.minutes === 13) return Response.json({ message: "Member unavailable." }, { status: 404 });
    people.find(p => p.id === body.member)!.limit = body.minutes;
    return Response.json({});
  }
  return Response.json(overview);
};
