// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import type { SessionIndexItem } from "@/types/events";
import { ThreadSearch } from "./ThreadSearch";

vi.mock("@/components/settings/SettingsNavigation", () => ({ useVisibleSettingsTabs: () => [] }));
vi.mock("./ThreadHero", () => ({ WorkspaceLogo: () => null }));
vi.mock("../atoms/AtomAvatar", () => ({ default: () => null }));

it("keeps Atom and managed thread results in Home on modified clicks", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });
  const onOpen = vi.fn();
  const atom = { id: "helper", sessionId: "chat", name: "Helper", role: "", created: new Date().toISOString(),
    harness: "codex" as const, folder: "/helper", template: null, routines: [], favorite: false, look: "carbon-blue" };
  const task = { sessionId: "child", title: "Review" } as SessionIndexItem;
  await act(async () => root.render(<ThreadSearch initial="All" threads={[]} atoms={[atom]} selected={null}
    onOpen={onOpen} onClose={vi.fn()} code={() => null} managed={() => [task]} files={() => []} pulls={() => []}
    onNew={vi.fn()} onFlags={vi.fn()} onUnread={vi.fn()} onAtom={vi.fn()} onBoard={vi.fn()}
    onAutomations={vi.fn()} onSettings={vi.fn()} onError={vi.fn()} />));
  await act(async () => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent === "Atoms")!.click());
  const results = document.querySelectorAll('[role="option"]');
  for (const result of results) {
    await act(async () => { result.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true })); });
  }
  expect(onOpen.mock.calls).toEqual([["chat"], ["child"]]);
});
