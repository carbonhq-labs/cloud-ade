// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseTranscript } from "@/lib/importTranscript";
import { setPageOpener } from "@/lib/pages";
import { invoke, LOCAL } from "@/lib/transport";
import ImportSettings from "./TranscriptImport";

vi.mock("@/lib/transport", () => ({ invoke: vi.fn(), LOCAL: "local" }));
const opened = vi.fn();
const jsonl = (...rows: unknown[]) => rows.map(row => JSON.stringify(row)).join("\n");
const user = (content: unknown) => ({ type: "user", message: { role: "user", content } });
const button = (label: string) => [...document.querySelectorAll("button")].find(b => b.textContent === label)!;
let root: ReturnType<typeof createRoot>;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setPageOpener(opened);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(() => root.render(<ImportSettings />));
});
afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  setPageOpener(null);
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function choose(source: string, name = "session.jsonl") {
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File([source], name)] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}

it("previews only Claude text and saves selected messages as literal local Page content on request", async () => {
  vi.mocked(invoke).mockResolvedValue({ id: "page" });
  const fence = "\x60".repeat(3);
  const input = "Hello\n" + fence + "\n<img src='https://invalid'>\n[run](javascript:alert())";
  await choose(jsonl(
    user(input), user([{ type: "tool_result", content: "private result" }]),
    { type: "assistant", message: { role: "assistant", content: [
      { type: "thinking", text: "private reasoning" },
      { type: "tool_use", text: "private tool" },
      { type: "text", text: "Answer" },
    ] } },
    user("password: dontshow"), user("sk-ant-example12345"), user("Bearer abc123"),
  ));
  expect(document.body.textContent).toContain(input);
  expect(document.body.textContent).toContain("Answer");
  expect(document.body.textContent).not.toMatch(/private result|private reasoning|private tool|dontshow|example12345|abc123/);
  expect(document.querySelector("img")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  expect(opened).not.toHaveBeenCalled();
  await act(() => document.querySelector<HTMLInputElement>('[aria-label="Include message 2"]')!.click());
  await act(async () => button("Save as local page").click());
  expect(invoke).toHaveBeenCalledExactlyOnceWith("create_page", {
    title: "Claude Code conversation", projectPaths: [],
    markdown: "## You\n\n" + fence + "text\n" + input.replace(fence, "\x60\u200b\x60\x60") + "\n" + fence + "\n\n",
  }, LOCAL);
  expect(opened).toHaveBeenCalledExactlyOnceWith({ server: LOCAL, id: "page" });
});

it("uses Codex message events once and falls back to typed response text for missing roles", async () => {
  const response = (role: string, type: string, text: string) => ({
    type: "response_item", payload: { type: "message", role, content: [{ type, text }] },
  });
  const source = jsonl(
    response("developer", "input_text", "private"), response("user", "input_text", "<environment_context>private"),
    response("user", "input_text", "Question"), { type: "event_msg", payload: { type: "user_message", message: "Question" } },
    { type: "response_item", payload: { type: "function_call_output", output: "private" } },
    response("assistant", "output_text", "Reply")
  );
  expect(parseTranscript(source).messages).toEqual([{ role: "user", text: "Question" }, { role: "assistant", text: "Reply" }]);
  await choose(source);
  expect(document.body.textContent).toContain("2 of 2");
  await act(() => button("Cancel").click());
  expect(document.body.textContent).not.toContain("Question");
  expect(invoke).not.toHaveBeenCalled();
});

it("bounds the preview, clears previous selections and keeps parser errors private", async () => {
  expect(() => parseTranscript(jsonl(...Array(501).fill(user("hello"))))).toThrow("shorter");
  expect(() => parseTranscript(jsonl(user("é".repeat(130_000))))).toThrow("shorter");
  await choose(jsonl(user("Question")));
  await choose("malformed with private-value");
  expect(document.body.textContent).not.toMatch(/Question|private-value/);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("No readable conversation");
  expect(invoke).not.toHaveBeenCalled();
});
