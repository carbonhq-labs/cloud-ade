// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ModelConnectionDrawer from "./ModelConnectionDrawer";
import type { Connection, Draft } from "./modelConnections";

let root: ReturnType<typeof createRoot>;
const close = vi.fn();
const check = vi.fn<(draft: Draft) => Promise<string[]>>();
const save = vi.fn<(draft: Draft) => Promise<void>>();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  check.mockResolvedValue(["one", "two", "one"]);
  save.mockResolvedValue(undefined);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function show(initial?: Connection) {
  await act(() => root.render(<ModelConnectionDrawer {...{ initial, check, save, close }} catalog={["opus"]} />));
}

function button(name: string) {
  return [...document.querySelectorAll("button")].find(el => (el.getAttribute("aria-label") ?? el.textContent) === name)!;
}

const click = (name: string) => act(async () => button(name).click());

async function fill(name: string, value: string) {
  const box = [...document.querySelectorAll("input")].find(el => (el.getAttribute("aria-label") ?? el.closest("label")?.textContent) === name)!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("filters providers, checks a coding plan and saves only selected models", async () => {
  await show();
  expect(document.querySelectorAll("section button")).toHaveLength(22);
  await fill("Search providers", "opencode.ai");
  expect(document.querySelectorAll("section button")).toHaveLength(1);
  await click("OpenCode Go");
  expect(document.body.textContent).toContain("https://opencode.ai/zen/go/v1/chat/completions");
  expect(button("Check key").disabled).toBe(true);
  await fill("API key", "test-key");
  await click("Add header");
  await fill("Header 1 name", "X-Project");
  await fill("Header 1 value", "project");
  await click("Check key");
  expect(document.body.textContent).toContain("Serves 2 of 2 models");
  await act(() => document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1].click());
  await click("Connect");
  expect(save).toHaveBeenCalledWith({
    name: "OpenCode Go", baseUrl: "https://opencode.ai/zen/go/v1", provider: "opencode", apiKey: "test-key",
    headers: [{ name: "X-Project", value: "project" }], models: ["two"],
  });
  expect(close).toHaveBeenCalledOnce();
});

it("supports a manual model for endpoints without discovery and leaves a rejected save open", async () => {
  check.mockRejectedValueOnce(new Error("No model list"));
  save.mockRejectedValueOnce(new Error("Couldn’t save"));
  await show();
  await click("OpenAI");
  expect(document.body.textContent).toContain("https://api.openai.com/v1/responses");
  await fill("API key", "test-key");
  await click("Check key");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("No model list");
  await click("Add model");
  await fill("Model ID", "custom-model");
  await click("Add");
  await click("Connect");
  expect(save.mock.calls[0][0].models).toEqual(["custom-model"]);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t save");
  expect(close).not.toHaveBeenCalled();
});

it("requires fresh credentials if an existing endpoint changes", async () => {
  await show({ id: "c", name: "Test", provider: "custom", baseUrl: "https://example.com/v1", headerNames: ["X-Test"], models: ["one"], enabled: true });
  expect(button("Save changes").disabled).toBe(false);
  await fill("API key", "test-key");
  await fill("Header 1 value", "project");
  await fill("Base URL", "https://example.org/v1");
  expect(button("Check key").disabled).toBe(true);
  expect(button("Save changes").disabled).toBe(true);
  for (const field of document.querySelectorAll<HTMLInputElement>('[type="password"]')) expect(field.value).toBe("");
  await fill("API key", "replacement");
  await click("Remove header 1");
  await click("Save changes");
  expect(save.mock.calls[0][0]).toMatchObject({ apiKey: "replacement", headers: [], baseUrl: "https://example.org/v1" });
});
