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

it("never lists or matches the id of a thread without a project", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });
  const thread = (id: string) => ({ sessionId: id, title: "Boost wifi", projectPath: `/me/.carbon/tasks/${id}`, cwd: "/w", branch: null,
    modified: new Date().toISOString(), created: new Date().toISOString() }) as unknown as SessionIndexItem;
  const threads = ["006be8b5-2e65-4978-a186-16b35adfc400", "5d93ddf5-5c15-493f-884c-ff1e00e9d2b7"].map(thread);
  await act(async () => root.render(<ThreadSearch initial="All" threads={threads} atoms={[]} selected={null}
    onOpen={vi.fn()} onClose={vi.fn()} code={() => null} managed={() => []} files={() => []}
    pulls={() => [{ number: 12, title: "Speed up" }]}
    onNew={vi.fn()} onFlags={vi.fn()} onUnread={vi.fn()} onAtom={vi.fn()} onBoard={vi.fn()}
    onAutomations={vi.fn()} onSettings={vi.fn()} onError={vi.fn()} />));
  const labels = () => [...document.querySelectorAll('[role="option"]')].map(o => o.textContent ?? "");
  const type = async (value: string) => act(async () => {
    const input = document.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await type("speed up");
  expect(labels().filter(l => l.includes("#12"))).toHaveLength(2);
  expect(labels().join()).not.toContain("006be8b5");
  await type("adfc400");
  expect(labels().filter(l => l.includes("Boost wifi"))).toEqual([]);
});
