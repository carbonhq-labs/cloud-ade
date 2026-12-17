// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CloudRepositories from "./CloudRepositories";

const items = [
  { repo: "sam/app", branch: "dev", defaultBranch: "main", branches: ["dev", "main", "release"], selected: false },
  { repo: "sam/site", branch: "main", defaultBranch: "main", branches: [], selected: true },
  { repo: "team/docs", branch: "", defaultBranch: "trunk", branches: [], selected: false },
];
const change = vi.fn();
const attach = vi.fn();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const press = (node: HTMLElement, key: string) => act(async () => {
  node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
});
const search = () => document.querySelector<HTMLInputElement>('[data-slot="dropdown-menu-sub-content"] input')!;
const type = (query: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search(), query);
  search().dispatchEvent(new Event("input", { bubbles: true }));
});
const triggers = () => document.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-sub-trigger"]');
const click = (node: HTMLElement) => act(async () => node.click());
const action = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label)!;
const open = () => press(host.querySelector("button")!, "Enter");
const render = () => act(() => root.render(<CloudRepositories items={items} onChange={change} onAttach={attach} />));

it("shows the primary even if unmarked and selects a branch with the keyboard", async () => {
  await render();
  expect(host.textContent).toBe("2 repos");
  await open();
  expect(triggers()[0].textContent).toBe("appdev");
  await press(triggers()[0], "ArrowRight");
  expect(search().placeholder).toBe("Search branches");
  expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(3);
  expect(document.querySelector('[aria-checked="true"]')?.textContent).toBe("dev");
  expect(document.body.textContent).toContain("mainDefault");
  expect(action("Remove repository")).toBeUndefined();
  await type("REL");
  await press(search(), "Enter");
  expect(change).toHaveBeenCalledExactlyOnceWith("sam/app", "release");
});

it("accepts a pushed branch by name and only removes additional repositories", async () => {
  await render();
  await open();
  await act(() => {
    triggers()[1].dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse", bubbles: true }));
  });
  await vi.waitFor(() => expect(search()).toBeTruthy());
  await type("../invalid");
  await press(search(), "Enter");
  expect(change).not.toHaveBeenCalled();
  await type("feature/theme");
  await press(search(), "Enter");
  expect(change).toHaveBeenCalledWith("sam/site", "feature/theme");
  await open();
  await click(triggers()[1]);
  await click(action("Remove repository"));
  expect(change).toHaveBeenLastCalledWith("sam/site", null);
});

it("only offers unselected repositories, with an option to attach another", async () => {
  await render();
  await open();
  await click(action("Add repositories"));
  expect(search().placeholder).toBe("Search repositories");
  expect(action("sam/app")).toBeUndefined();
  expect(action("sam/site")).toBeUndefined();
  await type("unknown");
  expect(document.body.textContent).toContain("No repositories found");
  await press(search(), "ArrowDown");
  expect(document.activeElement).toBe(action("Attach repository"));
  await act(() => search().focus());
  await type("DOCS");
  await press(search(), "Enter");
  expect(change).toHaveBeenCalledExactlyOnceWith("team/docs", "trunk");
  await open();
  await click(action("Add repositories"));
  await click(action("Attach repository"));
  expect(attach).toHaveBeenCalledTimes(1);
});

it("loads pushed branches and finds new GitHub repositories only on demand", async () => {
  const loadBranches = vi.fn(async () => ["main", "feat/remote"]);
  const discover = vi.fn(async () => ["Sam/App", "team/another"]);
  const connect = vi.fn();
  await act(() => root.render(<CloudRepositories items={items} onChange={change}
    loadBranches={loadBranches} discover={discover} connect={connect} />));
  await open();
  expect(loadBranches).not.toHaveBeenCalled();
  await press(triggers()[1], "ArrowRight");
  expect(loadBranches).toHaveBeenCalledExactlyOnceWith("sam/site");
  await type("remote");
  await press(search(), "Enter");
  expect(change).toHaveBeenCalledExactlyOnceWith("sam/site", "feat/remote");
  expect(discover).not.toHaveBeenCalled();
  await open();
  await click(action("Add repositories"));
  expect(action("Sam/App")).toBeUndefined();
  await type("another");
  await press(search(), "Enter");
  expect(connect).toHaveBeenCalledExactlyOnceWith("team/another");
});

it("shows a read-only summary without a change handler", async () => {
  await act(() => root.render(<CloudRepositories items={items.slice(0, 1)} />));
  expect(host.textContent).toBe("1 repo");
  await open();
  expect(document.querySelector('[role="menu"]')?.textContent).toBe("appdev");
  expect(triggers()).toHaveLength(0);
});
