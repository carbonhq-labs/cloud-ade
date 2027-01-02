import { useEffect, useState } from "react";
import { ArrowUpRight, FilePlus2, Mail, Plug } from "lucide-react";
import GitHubIcon from "@/components/GitHubIcon";
import { Markdown } from "@/components/chat/Markdown";
import ToolCall from "@/components/chat/ToolCall";
import { Button } from "@/components/ui/button";

import { googleNotes, missing, release, releaseNotes, repo, tag, url, type Lookup } from "./connections";
import type { Page } from "./outputs";

function Call({ server = "github", method, input, response, error = false, pending }: {
  server?: string; method: string; input: Record<string, string>; response: string; error?: boolean; pending?: boolean;
}) {
  return <ToolCall callId={method} name={`mcp__${server}__${method}`} toolType="mcp" title={null} input={input} rawInput={null}
    result={pending ? undefined : { text: response, isError: error, durationMs: 340, structured: null, exitCode: null, images: [] }}/>;
}

export function IntegrationResult({ lookup, live, save }: { lookup: Lookup; live?: boolean; save: (page: Page) => void }) {
  const [pending, wait] = useState(!!live);
  const [retry, tried] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const id = setTimeout(() => wait(false), 1100);
    return () => clearTimeout(id);
  }, [pending]);
  if (lookup === "gmail" || lookup === "drive" || lookup === "calendar" || lookup === "combined") {
    const gmail = lookup === "gmail";
    const title = gmail ? "Gmail searches" : lookup === "combined" ? "Drive and Calendar" : lookup === "drive" ? "Google Drive" : "Google Calendar";
    const markdown = googleNotes(lookup);
    return <div className="my-2 flex max-w-[500px] flex-col gap-2">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {gmail ? <Mail size={15}/> : <Plug size={15}/>}{title} · Sample results
      </div>
      {gmail ? <>
        <Call server="gmail" method="search_messages" input={{ query: "newer_than:30d category:updates", fields: "id", limit: "3" }}
          pending={pending} response='{"returned":3,"hasMore":true}'/>
        <Call server="gmail" method="search_messages" input={{ query: "subject:atom-demo-no-such-release", fields: "id", limit: "3" }}
          pending={pending} response='{"returned":0,"hasMore":false}'/>
      </> : <>
        {lookup !== "calendar" && <Call server="drive" method="search_files" input={{ query: "atom-demo-19cf502e" }}
          pending={pending} response='{"files":[]}'/>}
        {lookup !== "drive" && <Call server="carbon" method="find_connection" input={{ name: "Google Calendar" }}
          pending={pending} response="No connected server. Calendar search did not run."/>}
      </>}
      {!pending && <>
        <Markdown className="text-ui">{markdown}</Markdown>
        <Button className="self-start" size="sm" variant="outline" onClick={() => save({ title, markdown })}><FilePlus2/>Save to Page</Button>
      </>}
    </div>;
  }
  const failed = lookup === "timeout" && !retry;
  const absent = lookup === "missing";
  const disconnected = lookup === "notion" || lookup === "slack" || lookup === "disconnected";
  const name = lookup === "notion" ? "Notion" : lookup === "slack" ? "Slack" : lookup === "disconnected" ? "Gmail" : "GitHub";
  return <div className="my-2 flex max-w-[500px] flex-col gap-2">
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      {disconnected ? <Plug size={15}/> : <GitHubIcon className="size-4"/>}
      {name} · {disconnected ? "Not connected" : "Read-only snapshot"}
    </div>
    {disconnected ? <>
      <Call server="carbon" method="find_connection" input={{ name }} pending={pending} response="No connected server"/>
      {!pending && <p>The search didn’t run. Connect {name} in the desktop app to search it. No content was read.</p>}
    </> : <>
      {!absent && <Call method="get_repository" input={repo} pending={pending}
        response={failed ? "Request timed out. No repository data returned." : JSON.stringify({ full_name: repo.owner + "/" + repo.repo, private: false, html_url: url }, null, 2)} error={failed}/>}
      {failed && !pending && <div className="flex items-center gap-2">
        GitHub timed out.<Button size="sm" variant="outline" onClick={() => { tried(true); wait(true); }}>Retry</Button>
      </div>}
      {!failed && !pending && <>
        {!absent && <>
          <Call method="list_releases" input={repo} response={JSON.stringify([{ tag_name: tag }, { tag_name: "1.32.3" }])}/>
          <Call method="get_latest_release" input={repo} response={JSON.stringify({ tag_name: tag, html_url: release }, null, 2)}/>
        </>}
        <Call method="get_release_by_tag" input={{ ...repo, tag: missing }} error response="404 Not Found"/>
        {absent ? <p>GitHub couldn’t find a release tagged <code>{missing}</code>.</p> :
          <Markdown className="text-ui">{releaseNotes}</Markdown>}
        <div className="flex flex-wrap gap-3 text-xs">
          <a className="flex items-center gap-1 hover:underline" target="_blank" rel="noreferrer" href={url}>Repository<ArrowUpRight size={12}/></a>
          <a className="flex items-center gap-1 hover:underline" target="_blank" rel="noreferrer" href={absent ? url + "/releases" : release}>{absent ? "Releases" : tag}<ArrowUpRight size={12}/></a>
        </div>
      </>}
    </>}
    {!pending && !failed && !absent && <Button className="self-start" size="sm" variant="outline" onClick={() => save(disconnected ? { title: name + " connection", markdown: name + " was unavailable. The search did not run." } : { title: "SDK release", markdown: releaseNotes })}>
      <FilePlus2/>{disconnected ? "Keep in Carbon" : "Save to Page"}
    </Button>}
  </div>;
}
