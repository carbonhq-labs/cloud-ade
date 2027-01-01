import { mockIPC } from "@tauri-apps/api/mocks";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { RotateCcw } from "lucide-react";
import AssistantMessage from "@/components/chat/AssistantMessage";
import PageDocument from "@/components/spaces/PageDocument";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import DemoThemeBar from "@/demo/ThemeBar";
import { ChatSessionContext } from "@/hooks/useChatSession";
import { readPage, setPageOpener, type Page, type LocatedPage } from "@/lib/pages";
import { isWebClient } from "@/lib/transport";
import "streamdown/styles.css";
import "../App.css";
import "../components/spaces/spaces.css";

const query = new URLSearchParams(location.search);
const sessionId = query.get("session") || "demo";
const id = query.get("artifact") || "ac3ce382-506d-42fc-a528-987a36faede5";
const html = `<!doctype html><html><head><style>
body{margin:0;padding:16px 18px;font:14px system-ui}
header{display:flex;align-items:center;justify-content:space-between;margin-bottom:16px}
button{color:inherit;background:none;border:1px solid var(--border,#bbb);padding:5px 10px;border-radius:7px;cursor:pointer}
#plot{display:flex;align-items:end;height:144px;gap:6%}
.bar{flex:1;background:#5b81dc;border-radius:5px 5px 0 0;text-align:center;position:relative}
.bar:last-child{background:#2bad89}
small{position:absolute;bottom:calc(100% + 6px);left:0;right:0;font-variant-numeric:tabular-nums}
footer{display:flex;justify-content:space-between;font-size:12px;padding-top:8px;color:var(--muted-foreground,#888)}
</style></head>
<body><header><strong>Median build time</strong><button>Show seconds</button></header>
<div id="plot"></div><footer><span>Monday</span><span>Friday</span></footer>
<script>
let minutes=true;
const button=document.querySelector("button");
function draw(){
 button.textContent=minutes?"Show seconds":"Show minutes";
 document.querySelector("#plot").innerHTML=[12,10,9,7,6].map(n=>'<div class="bar" style="height:'+n*10+'px"><small>'+(minutes?n+'m':n*60+'s')+'</small></div>').join("");
}
button.onclick=()=>{minutes=!minutes;draw()};draw();
</script></body></html>`;

const response = [
  "Builds took **half as long** by Friday. The median fell from 12 minutes to 6 over five days.",
  "```carbon-artifact\n" + id + "\n```",
  "The biggest improvement came from caching dependencies. We can track the change with $\\Delta t = t_{Friday} - t_{Monday}$.",
  "```mermaid\nflowchart LR\n  A[Install] --> B[Build]\n  B --> C[Test]\n  C --> D[Deploy]\n```",
  "```markdown\n### Next steps\n- Check the cache hit rate\n- Compare cold builds\n```",
  '```svg\n<svg xmlns="http://www.w3.org/2000/svg" width="160" height="32"><path fill="none" stroke="#2bad89" stroke-width="3" d="M2 3 L45 14 L76 16 L120 24 L158 30"/></svg>\n```',
  "```html\n<button>Source example</button>\n```",
].join("\n\n");

if (!isWebClient()) {
  let page: Page;
  mockIPC((cmd, payload) => {
    if (cmd === "save_html_artifact") {
      const { title, html } = payload as { title: string; html: string };
      const a = document.createElement("a");
      a.download = title + ".html";
      a.href = URL.createObjectURL(new Blob([html], { type: "application/octet-stream" }));
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      return;
    }
    const request = payload as { cmd: string; args: Page };
    switch (cmd === "server_invoke" ? request.cmd : cmd) {
      case "get_feature_flags": return { pagesEnabled: true };
      case "read_chat_artifact": return { title: "Build times", html };
      case "create_page": {
        const now = new Date().toISOString();
        page = { ...request.args, id: crypto.randomUUID(), created: now, modified: now, revision: 1, favorite: false, trashed: false };
        return page;
      }
      case "read_page": return page;
      case "update_page":
        page = { ...page, ...request.args, revision: page.revision + 1 };
        return page;
      case "page_backlinks":
      case "list_page_assets": return [];
      default: return null;
    }
  }, { shouldMockEvents: true });
}

function Demo() {
  const [offset, setOffset] = useState(response.length);
  const [page, setPage] = useState<LocatedPage<Page>>();
  const streaming = offset < response.length;
  useEffect(() => {
    setPageOpener(target => void readPage(target).then(setPage));
    return () => setPageOpener(null);
  }, []);
  useEffect(() => {
    if (!streaming) return;
    const timer = setInterval(() => setOffset(n => Math.min(response.length, n + 4)), 55);
    return () => clearInterval(timer);
  }, [streaming]);
  return <TooltipProvider>
    <DemoThemeBar />
    <main className="mx-auto max-w-3xl px-6 pb-48 pt-8">
      <div className="mb-6 flex items-center justify-between gap-2">
        <h1 className="font-medium">{page ? "Spaces" : "Build performance"}</h1>
        {page ? <Button variant="outline" size="sm" onClick={() => setPage(undefined)}>Back to chat</Button>
          : <Button variant="outline" size="sm" onClick={() => setOffset(streaming ? response.length : 0)}>
            <RotateCcw />{streaming ? "Finish reply" : "Replay reply"}
          </Button>}
      </div>
      {page ? <div className="flex h-[75vh] rounded-xl border">
        <PageDocument page={page} active projects={[]} visibleProjects={null} onSaved={setPage}
          onMoved={() => {}} onTrashed={() => setPage(undefined)} onFlushReady={() => {}} />
      </div> : <ChatSessionContext.Provider value={{ cwd: null, sessionId }}>
        <AssistantMessage key={String(streaming)} text={response.slice(0, offset)} streaming={streaming} />
      </ChatSessionContext.Provider>}
    </main>
  </TooltipProvider>;
}

createRoot(document.getElementById("root")!).render(<Demo />);
