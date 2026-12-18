// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { atomPresence, type AtomPresence } from "@/components/atoms/types";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BoardOverview } from "@/lib/board/types";
import Rail, { type RailPlace } from "./Rail";

vi.mock("@/components/WorkspacePreview", () => ({ useWorkspacePreview: () => ({ demo: false }) }));

it("shows the Board dot only for unread messages in active, non-Atom channels", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const channel = { path: "general", shared: false, readers: [], followers: [], unread: 1 };
  const board: BoardOverview = {
    state: "on",
    counts: { inbox: 2, threads: 1, mentions: 1, tasks: 3 },
    channels: [
      { ...channel, path: "atoms/ada", atomId: "ada" },
      { ...channel, path: "old", archived: { at: "", purgeAt: "" } },
    ],
  };
  const noop = () => {};
  const label = (place: RailPlace = "home", presence: AtomPresence = "idle", atomsNeedYou = false) => {
    act(() => root.render(<TooltipProvider>
      <Rail place={place} spaces={false} onHome={noop} onAtoms={noop} onSpaces={noop} onDesign={noop}
        onIssues={noop} footer={null} board={board} atomsPresence={presence} atomsNeedYou={atomsNeedYou} />
    </TooltipProvider>));
    return host.querySelector('button[aria-label^="Board"]')?.getAttribute("aria-label");
  };
  try {
    expect(label()).toBe("Board");
    const child = { running: true, waiting: false };
    expect(label("home", atomPresence("in_progress", false, false, [child]))).toBe("Board");
    expect(label("home", atomPresence("completed", false, false, [child]), true)).toBe("Board");
    expect(label("home", atomPresence("idle", false, false, [{ ...child, waiting: true }]), true)).toBe("Board");
    expect(label("home", atomPresence("completed", false, false, []), true)).toBe("Board");
    board.channels.push(channel);
    expect(label()).toBe("Board, needs you");
    expect(label("atoms")).toBe("Board");
    channel.unread = 0;
    expect(label()).toBe("Board");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
