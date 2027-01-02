import { ThreadIcon } from "@/components/icons/ThreadIcon";
import { useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, CircleAlert, List, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HeaderIconButton as Icon } from "@/components/layout/IssueTabs";
import { Device } from "./Panels";
import { totals, type Job } from "./model";

export type Decision = "limit" | "question";
export const choices = {
  switch: "Switch to Work", wait: "Wait until 14:30", retry: "Rerun on Mac mini", skip: "Mark inconclusive",
};
export function decisionTitle(limited: number) {
  if (!limited) return "Rerun the updater check?";
  return "Switch " + limited + (limited === 1 ? " thread" : " threads") + " to Codex Work?";
}

export function DecisionCard({ jobs, selected, change, open, viewLimited, answer, minimize }: {
  jobs: Job[]; selected: Decision; change: (d: Decision) => void; open: (item: Job) => void;
  viewLimited: () => void;
  answer: (choice: keyof typeof choices) => void; minimize: () => void;
}) {
  const { limited, question, decisions } = totals(jobs);
  const [list, setList] = useState(false);
  const n = limited.length;
  const limit = n > 0 && (selected === "limit" || !question);
  const current = limit ? limited[0] : question;
  const overview = list && decisions > 1;
  const pick = (choice: Decision) => { setList(false); change(choice); };
  const next = () => pick(limit ? "question" : "limit");
  if (!current) return null;
  const threads = n === 1 ? "1 thread" : n + " threads";
  return <section className="crew-card thread-decision" aria-label="Needs you" onKeyDown={event => {
    if (event.key === "Escape") {
      if (overview) setList(false);
      else minimize();
    }
    if (decisions === 2 && ["ArrowRight", "ArrowLeft"].includes(event.key)) next();
  }}>
    <div className="crew-decision-header">
      <span className="flex items-center gap-1.5 font-medium text-accent-command"><CircleAlert size={14}/>Needs you</span>
      {overview ? <span>{decisions}</span> : <span className="crew-source"><Device host={current.host}/>{current.host}</span>}
      <div className="ml-auto flex items-center">
        {decisions > 1 && <Icon expanded={overview} label="All decisions" onClick={() => setList(!overview)}><List/></Icon>}
        {decisions > 1 && !overview && <>
          <Icon label="Previous decision" onClick={next}><ChevronLeft/></Icon>
          <span className="tabular-nums">{limit ? 1 : 2} of {decisions}</span>
          <Icon label="Next decision" onClick={next}><ChevronRight/></Icon>
        </>}
        <Icon label="Minimize decision" onClick={minimize}><X/></Icon>
      </div>
    </div>
    {overview && question ? <>
      <button className="crew-line" onClick={() => pick("limit")}>
        <Device host={limited[0].host}/><span className="grow">{decisionTitle(n)}<small>{limited[0].host} · Personal limit</small></span><ChevronRight size={14}/>
      </button>
      <button className="crew-line" onClick={() => pick("question")}>
        <Device host={question.host}/><span className="grow">{decisionTitle(0)}<small>{question.host} · Simulator quit</small></span><ChevronRight size={14}/>
      </button>
    </> : <>
      <div aria-live="polite" aria-atomic="true" className="crew-question">
        <h3>{decisionTitle(limit ? n : 0)}</h3>
        <p>{limit ? "Personal reached its limit. Work has 76% left and supports the same model."
          : "The simulator quit before the first assertion. A clean run takes about four minutes."}</p>
      </div>
      <div className="crew-decision-actions">
        <Button size="sm" variant="ghost" className="crew-view-source" onClick={() => limit ? viewLimited() : open(current)}>
          <ThreadIcon/>{limit ? "View " + threads : "View thread"}<ArrowUpRight/>
        </Button>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => answer(limit ? "wait" : "skip")}>
            {limit ? choices.wait : choices.skip}
          </Button>
          <Button size="sm" onClick={() => answer(limit ? "switch" : "retry")}>
            {limit ? choices.switch : choices.retry}
          </Button>
        </div>
      </div>
    </>}
  </section>;
}
