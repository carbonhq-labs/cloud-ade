// @vitest-environment happy-dom
import { act, type ComponentProps, type ContextType } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Navigation, ToolPanel } from "./AtomThreads";
import { atomWork, matchesMachine } from "./atomWork";
import { WorkspaceData } from "./data";

vi.mock("@/lib/servers", () => ({
  useServers: () => Array.from({ length: 8 }, (_, i) => ({ id: "cloud-" + i, on: true })),
  serverConnected: (id: string) => id === "local" || id === "cloud-live",
  serverName: (id: string) => id,
}));
vi.mock("@/hooks/useSubscriptionUsage", () => ({ useSubscriptionUsage: () => ({ rows: [] }) }));

it("stacks Cloud sessions and opens their combined thread list without merging subscription filters", () => {
  type Props = ComponentProps<typeof ToolPanel>;
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = vi.fn<Props["pool"]["show"]>();
  const atom = { folder: "/atom" } as Props["atom"];
  const pool: Props["pool"] = {
    tab: "Machines", show, owner: "atom", server: "local", pending: [], routes: {}, machines: [],
    group: "All", machine: "", harness: "", error: "", draft: undefined, decide: vi.fn(), editRules: vi.fn(),
  };
  const servers = ["cloud-0", "cloud-live", "cloud-live", "build", "local"];
  const threads = servers.map((id, i) => ({
    sessionId: String(i), cwd: id === "local" ? "/repo" : "carbon://" + id + "/repo", status: "in_progress",
  })) as Props["threads"];
  const work = atomWork(threads, {}, {}, new Set(), {}, t => t.sessionId !== "0");
  const render = (items: Props["threads"]) => act(() => root.render(
    <WorkspaceData.Provider value={{ work } as ContextType<typeof WorkspaceData>}>
      <ToolPanel atom={atom} pool={pool} threads={items}/>
    </WorkspaceData.Provider>
  ));
  const rows = () => [...host.querySelectorAll<HTMLButtonElement>(".atom-machine-row")];
  try {
    render([]);
    expect(rows()).toHaveLength(2);
    expect(rows()[1].textContent).toContain("Cloud");
    expect(rows()[1].textContent).toContain("Offline");
    expect(rows()[1].textContent).toContain("0 running · 0 total");
    render(threads);
    expect(rows()).toHaveLength(3);
    const cloud = rows()[1];
    expect(cloud.textContent).toContain("Connected");
    expect(cloud.textContent).toContain("2 running · 3 total");
    act(() => cloud.click());
    const filter = show.mock.calls[0][1]!;
    expect(servers.filter(id => matchesMachine(filter, id))).toEqual(servers.slice(0, 3));
    expect(matchesMachine(filter, null)).toBe(false);
    expect(matchesMachine("cloud-live", "cloud-0")).toBe(false);
    expect(matchesMachine("cloud-live", "cloud-live")).toBe(true);
    act(() => root.render(<Navigation pool={{ ...pool, tab: "Threads", machine: filter }}/>));
    expect(host.textContent).toContain("Cloud");
  } finally {
    act(() => root.unmount());
  }
});
