import { mockIPC } from "@tauri-apps/api/mocks";
import { useState } from "react";
import ReactDOM from "react-dom/client";
import FileTree from "@/components/files/FileTree";
import { Button } from "@/components/ui/button";
import DemoThemeBar from "@/demo/ThemeBar";
import type { DirEntry } from "@/types/events";
import "../App.css";

const dir = (path: string, ignored = false): DirEntry => ({ name: path.split("/").pop()!, path, isDir: true, ignored });
const file = (path: string, ignored = false): DirEntry => ({ ...dir(path, ignored), isDir: false });
// `?rows=2000` fills `src/many`, for what a big directory costs to open.
const many = Number(new URLSearchParams(location.search).get("rows")) || 40;
const listing: Record<string, DirEntry[]> = {
  "": [dir("docs"), dir("node_modules", true), dir("src"), file(".env", true), file("package.json"), file("README.md")],
  docs: [file("docs/pages.md")],
  node_modules: [],
  src: [dir("src/lib"), dir("src/many"), file("src/App.tsx"), file("src/a-file-with-a-name-long-enough-to-be-cut-off-at-the-edge.ts")],
  "src/lib": [file("src/lib/fileTree.ts"), file("src/lib/utils.ts")],
  "src/many": Array.from({ length: many }, (_, i) => file(`src/many/row-${i + 1}.ts`)),
};
const reads: string[] = [];
mockIPC((cmd, payload) => {
  const { cmd: inner, args } = (payload ?? {}) as { cmd?: string; args?: { dir?: string } };
  if ((cmd === "server_invoke" ? inner : cmd) !== "list_dir") return null;
  const at = (cmd === "server_invoke" ? args?.dir : (payload as { dir?: string }).dir) ?? "";
  reads.push(at || "/");
  return listing[at] ?? [];
});

function Demo() {
  const [open, setOpen] = useState<string | null>("src/App.tsx");
  const [reveal, setReveal] = useState(0);
  const [filtering, setFiltering] = useState(false);
  const [turn, setTurn] = useState(0);
  const show = (path: string) => { setOpen(path); setReveal(n => n + 1); };
  return <main className="grid min-h-screen content-start gap-4 bg-background p-8 text-foreground">
    <DemoThemeBar />
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" onClick={() => show("src/lib/utils.ts")}>Open utils.ts from a link</Button>
      <Button size="sm" variant="outline" onClick={() => setFiltering(!filtering)}>Filter {filtering ? "off" : "on"}</Button>
      <Button size="sm" variant="outline" onClick={() => setTurn(turn + 1)}>End a turn</Button>
    </div>
    <div className="flex h-96 w-64 flex-col border border-border bg-sidebar">
      <FileTree cwd="/demo" active revision={String(turn)} selected={open} reveal={reveal} onOpen={show} filtering={filtering} />
    </div>
    <output className="font-mono text-xs text-muted-foreground">open {open} · read {reads.join(" ")}</output>
  </main>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
