import { useEffect, useReducer, useState, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";

import AssistantMessage from "@/components/chat/AssistantMessage";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkspaceData } from "@/components/workspace/data";
import DemoThemeBar from "@/demo/ThemeBar";
import { ChatSessionContext } from "@/hooks/useChatSession";
import { setIssueOpener } from "@/lib/issue";
import { setLinkOpener } from "@/lib/openLink";
import type { GithubReference } from "@/types/events";
import "streamdown/styles.css";
import "@/components/workspace/threads.css";
import "../App.css";

/// The numbers in a reply (#269): the thread's own pull request and linked
/// issue are known here, the rest are looked up through a stand-in for GitHub.

const REPO = "https://github.com/carbonhq-labs/cloud-ade";
const row = (kind: GithubReference["kind"], number: number, state: string, title: string, isDraft = false): GithubReference => ({
  kind, number, state, title, isDraft, id: String(number),
  url: `${REPO}/${kind === "issue" ? "issues" : "pull"}/${number}`,
  additions: kind === "issue" ? null : 1700, deletions: kind === "issue" ? null : 155,
});
const KNOWN = [
  row("pull_request", 259, "MERGED", "Show borders and outlines in an SVG export"),
  row("pull_request", 257, "MERGED", "Read half an emoji from a page"),
  row("pull_request", 240, "CLOSED", "An attempt that was dropped"),
  row("pull_request", 262, "OPEN", "Still a draft", true),
  row("pull_request", 263, "OPEN", "Another thread's pull request"),
  row("issue", 248, "CLOSED", "SVG export leaves out borders and outlines"),
  row("issue", 249, "OPEN", "PNG export cuts strokes"),
  row("issue", 252, "CLOSED", "Browser commands fail on half an emoji"),
];

const log: string[] = [];
const say = (line: string) => { log.unshift(line); window.dispatchEvent(new Event("demo-log")); };
let offline = false;

(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  transformCallback: () => 0,
  invoke: async (outer: string, { cmd, args }: { cmd?: string; args?: { repo: string | null; numbers: number[] } }) => {
    if (outer === "plugin:event|listen") return 0;
    if (outer === "browser_tabs") return [];
    if (cmd !== "github_references" || !args) throw new Error("demo: no server");
    say(`asked GitHub for ${args.numbers.join(", ")} in ${args.repo ?? "the thread's repository"}`);
    await new Promise((done) => setTimeout(done, 400));
    if (offline) throw new Error("demo: offline");
    return KNOWN.filter((r) => args.numbers.includes(r.number));
  },
};
setLinkOpener((url) => say(`opened ${url}`));
setIssueOpener((issue) => say(`opened issue ${issue.identifier}`));

const TEXT = `#257 (half an emoji) is merged and #252 is closed. #259 is merged and #248 is closed, while #249 is open.

#261 is this thread's own. #240 was dropped, #262 is a draft and #263 is open elsewhere.

- By name: cloud-ade#259 and carbonhq-labs/cloud-ade#248.
- By address: [the borders change](${REPO}/pull/259) and [its issue](${REPO}/issues/248).
- Not on GitHub: #99999 and #99999999999999999999999. In code: \`#259\`.`;

const thread = { sessionId: "demo", projectPath: "/demo", cwd: "/demo", branch: "strokes", title: "Keep strokes outside a layer",
  canvases: [], issues: [{ tracker: "github", id: "248", identifier: "carbonhq-labs/cloud-ade#248", title: KNOWN[5].title, url: KNOWN[5].url }] };
const data = {
  items: [thread], projects: [{ path: "/demo", name: "cloud-ade", remote: "github.com/carbonhq-labs/cloud-ade" }],
  pulls: [], pullOwner: null,
  prFor: () => ({ number: 261, title: "Keep strokes outside a layer", state: "OPEN", isDraft: false, checksState: "CLEAR", additions: 90, deletions: 12 }),
} as unknown as ComponentProps<typeof WorkspaceData>["value"];

function Demo() {
  const [, render] = useReducer((n: number) => n + 1, 0);
  const [length, setLength] = useState(TEXT.length);
  useEffect(() => {
    window.addEventListener("demo-log", render);
    return () => window.removeEventListener("demo-log", render);
  }, []);
  useEffect(() => {
    if (length >= TEXT.length) return;
    const timer = setTimeout(() => setLength(length + 1), 20);
    return () => clearTimeout(timer);
  }, [length]);
  return (
    <TooltipProvider>
      <main className="mx-auto flex max-w-3xl flex-col gap-6 p-8">
        <DemoThemeBar />
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setLength(0)}>Stream it</Button>
          <Button variant="outline" onClick={() => { offline = !offline; render(); }}>{offline ? "Go online" : "Go offline"}</Button>
        </div>
        <ChatSessionContext value={{ cwd: "/demo", sessionId: "demo" }}>
          <WorkspaceData value={data}>
            <div className="thread-turn text-chat">
              <AssistantMessage text={TEXT.slice(0, length)} streaming={length < TEXT.length} />
            </div>
          </WorkspaceData>
        </ChatSessionContext>
        <pre className="text-xs text-muted-foreground">{log.join("\n")}</pre>
      </main>
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Demo />);
