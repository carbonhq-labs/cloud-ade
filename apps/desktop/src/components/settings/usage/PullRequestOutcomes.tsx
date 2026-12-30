import { useState } from "react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { machinesOf } from "@/lib/projectMachines";
import { invoke, LOCAL, serverOfPath } from "@/lib/transport";
import type { Project, SessionIndexItem } from "@/types/events";
import { repository, type Pull } from "../activity/data";
import { pullOutcomes } from "./pullOutcomes";

export default function PullRequestOutcomes({ projects }: { projects: Project[] }) {
  const [selected, select] = useState("");
  const checkouts = projects.flatMap(machinesOf).filter(p => serverOfPath(p.path) === LOCAL);
  const repos = [...new Set(checkouts.map(p => repository(p.remote)).filter((r): r is string => !!r))];
  const repo = repos.includes(selected) ? selected : repos[0];
  const paths = checkouts.filter(p => repository(p.remote) === repo).map(p => p.path);
  return <section className="settings-section min-w-0" data-setting="Pull request outcomes">
    <h2>Pull request outcomes</h2>
    <div className="settings-card grid gap-3 p-4 text-ui">
      {repo ? <>
        <SelectField label="GitHub repository" size="sm" className="max-w-full" value={repo}
          onChange={select} options={repos.map(value => ({ value, label: value }))} />
        <Results key={JSON.stringify([repo, paths])} repo={repo} paths={paths} />
      </> : <p className="text-muted-foreground">Attach a local GitHub repository to compare merge rates by agent and model.</p>}
    </div>
  </section>;
}

function Results({ repo, paths }: { repo: string; paths: string[] }) {
  const [report, setReport] = useState<ReturnType<typeof pullOutcomes>>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function check() {
    setBusy(true);
    setFailed(false);
    setReport(undefined);
    try {
      const [pulls, active, archived] = await Promise.all([
        invoke<Pull[]>("activity_pulls", { repo }, LOCAL),
        ...[false, true].map(archived => invoke<SessionIndexItem[]>("list_session_index_items", { archived }, LOCAL)),
      ]);
      setReport(pullOutcomes([...active, ...archived].filter(s => paths.includes(s.projectPath)), pulls));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <p className="text-muted-foreground">Check up to 1,000 pull requests updated in the last two years. Carbon matches branches to a single local worktree session and uses its last recorded agent and model. This association doesn’t establish authorship.</p>
    <Button size="sm" variant="outline" className="justify-self-start" disabled={busy} onClick={check}>
      {busy ? "Checking GitHub…" : "Check GitHub"}
    </Button>
    {failed && <p role="alert">Couldn’t load pull requests. Check GitHub access and the connection to Carbon.</p>}
    {report && <p role="status">{report.matched} of {report.total} pull requests matched. Merge rates exclude open pull requests.</p>}
    {!!report?.rows.length && <div className="overflow-x-auto">
      <table className="w-full text-right tabular-nums" aria-label="Pull request outcomes by agent and model">
        <thead><tr><th className="text-left">Agent / model</th><th>Merged</th><th>Rate</th><th>Open</th><th>Median to merge</th></tr></thead>
        <tbody>{report.rows.map(r => <tr key={JSON.stringify([r.agent, r.model])}>
          <td className="py-2 text-left wrap-anywhere">{r.agent} · {r.model || "Unknown"}</td>
          <td>{r.merged}/{r.resolved}</td><td>{r.rate == null ? "—" : r.rate + "%"}</td><td>{r.open}</td>
          <td>{r.median == null ? "—" : r.median < 0.1 ? "<0.1 h" : r.median.toFixed(1) + " h"}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </>;
}
