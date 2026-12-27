// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatSessionContext } from "@/hooks/useChatSession";
import { TooltipProvider } from "../ui/tooltip";
import AssistantMessage from "./AssistantMessage";

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/transport", () => ({
  invoke: read, fileSrc: String, qualify: String, serverOfSession: () => "local",
  splitPath: (path: string) => ({ server: "local", path }), displayPath: String,
}));
vi.mock("@/hooks/useFeatureFlags", () => ({ useFeatureFlags: () => ({ pagesEnabled: true }) }));
vi.mock("./AtomMessageReactions", () => ({ useAtomMessageReactions: () => null }));
vi.mock("./MessageActions", () => ({ default: () => null }));
vi.mock("../workspace/References", () => ({ referenceComponents: {} }));
vi.mock("@/lib/chatArtifact", () => ({ saveArtifactPage: vi.fn(), saveHtmlArtifact: vi.fn() }));

let root: Root;
const id = "11d873c8-66ec-441d-80ce-b16e02ce564a";
const fence = "```carbon-artifact\n" + id;

beforeEach(() => {
  read.mockReset();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

async function reply(text: string, streaming = true, sessionId = "chat") {
  await act(async () => {
    root.render(<TooltipProvider><ChatSessionContext.Provider value={{ sessionId, cwd: null }}>
      <AssistantMessage text={text} streaming={streaming} />
    </ChatSessionContext.Provider></TooltipProvider>);
  });
}

it("paints each addition immediately and fades only the new words", async () => {
  await reply("Older words");
  expect(document.querySelector(".stream-start")).toBeTruthy();
  await reply("Older words and more");
  expect(document.querySelector(".stream-start")).toBeNull();
  const words = [...document.querySelectorAll<HTMLElement>("[data-sd-animate]")];
  expect(document.body.textContent).toBe("Older words and more");
  expect(words[0].style.getPropertyValue("--sd-duration")).toBe("0ms");
  expect(words.at(-1)?.style.getPropertyValue("--sd-duration")).toBe("150ms");
  expect(words.at(-1)?.style.getPropertyValue("--sd-delay")).not.toMatch(/^[1-9]/);
  expect(document.querySelector("[node]")).toBeNull();
  await reply("Final answer", false);
  expect(document.querySelector("[data-sd-animate]")).toBeNull();
  expect(document.body.textContent).toBe("Final answer");
});

it("waits for a complete reference and reads it in the current chat", async () => {
  read.mockResolvedValue({ title: "Graph", html: "<b>Chart</b>" });
  await reply(fence);
  expect(read).not.toHaveBeenCalled();
  await reply(fence + "\n```");
  expect(read).toHaveBeenCalledExactlyOnceWith("read_chat_artifact", { id, sessionId: "chat" });
  expect(document.querySelector("iframe")?.title).toBe("Graph");
  await reply(fence + "\n```", false, "other");
  expect(read).toHaveBeenLastCalledWith("read_chat_artifact", { id, sessionId: "other" });
});

it("keeps irregular references inert and lets readers retry unavailable ones", async () => {
  await reply("```carbon-artifact\n../bad\n```", false);
  expect(read).not.toHaveBeenCalled();
  read.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ title: "Graph", html: "<b>Chart</b>" });
  await reply(fence + "\n```", false);
  expect(document.body.textContent).toContain("Preview unavailable");
  await act(async () => document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(document.querySelector("iframe")?.title).toBe("Graph");
});
