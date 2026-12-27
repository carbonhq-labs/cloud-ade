import { artifactPageMarkdown } from "./pageMarkdown";
import { openPage, type Page } from "./pages";
import { invoke, LOCAL, serverOfSession } from "./transport";

export type ChatArtifact = { title: string; html: string };

export async function saveArtifactPage(sessionId: string, { title, html }: ChatArtifact) {
  const server = serverOfSession(sessionId);
  const { id } = await invoke<Page>("create_page", {
    title, markdown: artifactPageMarkdown(html), projectPaths: [],
  }, server);
  openPage({ id, server });
}

export async function saveHtmlArtifact(title: string, html: string): Promise<void> {
  const name = Array.from(title.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>:"/\\|?*]/gu, "-")
    .replace(/\.html?$/i, "").replace(/^[. ]+|[. ]+$/g, "")).slice(0, 60).join("") || "Chart";
  if ("__TAURI_INTERNALS__" in window) {
    await invoke("save_html_artifact", { title: name, html }, LOCAL);
    return;
  }
  const link = window.document.createElement("a");
  link.download = `${name}.html`;
  link.href = URL.createObjectURL(new Blob([html], { type: "application/octet-stream" }));
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
}
