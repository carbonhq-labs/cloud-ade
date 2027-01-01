import { useTranslate, dateFormatter } from "@/lib/i18n";
import { Fragment, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { contribution, type Report } from "./report";

export function Choice<T extends string>({ label, options, value, pick }: {
  label: string; options: T[]; value: T; pick: (v: T) => void;
}) {
  return <div className="activity-choice" role="group" aria-label={label}>
    {options.map(o => <button key={o} type="button" aria-pressed={value === o} onClick={() => pick(o)}>{o}</button>)}
  </div>;
}

const teal = "var(--activity-teal)";
const red = "#de6166";
const palette = [teal, "#5788e9", "#bc8ae3", "#e7a74f", "#da7399", "#7dba61"];
const date = dateFormatter("en-US", { month: "short", day: "numeric" });
const month = dateFormatter("en-US", { month: "short" });
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const clock = (h: number) => String(h).padStart(2, "0");
const number = (v: number) => Number(v.toFixed(1)).toLocaleString();
const hours = (n: number) => n > 0 && n < 1 / 60 ? Math.max(1, Math.round(n * 3600)) + "s" :
  n > 0 && n < 0.1 ? Math.round(n * 60) + "m" : number(n) + "h";

function curve(values: number[], max: number) {
  const x = (i: number) => i * 1000 / Math.max(1, values.length - 1);
  const y = (v: number) => 100 - 100 * v / max;
  if (values.length === 1) return `M0 ${y(values[0])}H1000`;
  return values.reduce((path, v, i) => {
    if (!i) return "M0 " + y(v);
    const tangent = (j: number) => {
      const a = values[j] - values[j - 1], b = values[j + 1] - values[j];
      return a * b > 0 ? 2 * a * b / (a + b) : 0;
    };
    return path + `C${x(i - 2/3)} ${y(values[i - 1] + tangent(i-1)/3)} ${x(i - 1/3)} ${y(v - tangent(i)/3)} ${x(i)} ${y(v)}`;
  }, "");
}

type Metric = { name: string; note: string; now: number | null; last: number | null; values?: number[]; unit?: "%" | "h" };
function MetricCell({ name, note, now, last, values, unit }: Metric) {
  const tr = useTranslate();
  const format = (v: number) => unit === "h" ? hours(v) : number(v) + (unit || "");
  const delta = now === null || last === null ? null : now - last;
  const peak = values && Math.max(...values, 0.001);
  const path = values && curve(values, 100);
  return <div data-setting={name}>
    <Tooltip><TooltipTrigger asChild><span tabIndex={0}>{name}</span></TooltipTrigger>
      <TooltipContent className="max-w-64">{note}</TooltipContent></Tooltip>
    <strong>{now === null ? "—" : format(now)}</strong>
    {unit === "%" ? <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden>
      <defs><pattern id="activity-dots" width="27" height="14" patternUnits="userSpaceOnUse"><circle cx="7" cy="7" r="6" fill={teal} opacity=".45" /></pattern></defs>
      <path d={path + "V100H0Z"} fill="url(#activity-dots)" />
      <path d={path} fill="none" stroke={teal} vectorEffect="non-scaling-stroke" />
    </svg> : values ? <div className="activity-mini" aria-hidden>
      {values.map((v, i) => <i key={i} style={{ height: v * 100 / peak! + "%" }} />)}
    </div> : <div className="activity-comparison">{[now, last].map((v,i) =>
      <div key={i}>{i ? tr("Last") : tr("Now")}<i><b style={{ width: (v || 0) * 100 / Math.max(now || 0, last || 0, 1) + "%" }} /></i></div>)}</div>}
    <span>{delta === null ? last === null ? tr("No last period") : tr("No merged PRs") :
      (delta > 0 ? "+" : delta < 0 ? "−" : "") + (unit === "%" ? Math.abs(delta) + " pp" : format(Math.abs(delta))) + (" " + tr("vs last period"))}</span>
  </div>;
}

export function Summary({ report: { current: c, last: l, bins }, reviews }: { report: Report; reviews: boolean }) {
  const tr = useTranslate();
  return <section className="activity-summary settings-card" style={{ "--metrics": reviews ? 6 : 5 } as CSSProperties} aria-label={tr("Period comparison")}>
    <MetricCell name="Carbon contribution" note={tr("Share of merged pull requests linked to Carbon sessions, deliveries or reviews.")}
      now={contribution(c)} last={contribution(l)} unit="%" values={bins.map(b => contribution(b) ?? 0)} />
    {reviews && <MetricCell name="Issues detected" note={tr("Distinct findings last seen in Carbon code reviews during this period.")} now={c.issues} last={l.issues} />}
    <MetricCell name="PRs contributed to" note={tr("Distinct pull requests linked to Carbon branches, reviews or deliveries.")}
      now={c.pulls.size} last={l.pulls.size} />
    <MetricCell name="PRs merged" note={tr("Pull requests merged with Carbon contributions.")} now={c.merged} last={l.merged} values={bins.map(b => b.merged)} />
    <MetricCell name="Feedback loops" note={tr("Agent follow-ups triggered by pull request reviews, comments, conflicts or CI.")}
      now={c.loops} last={l.loops} values={bins.map(b => b.loops)} />
    <MetricCell name="Agent hours" note={tr("Time spent on completed turns. Older Cloud records use elapsed time from request to completion.")}
      now={c.hours} last={l.hours} unit="h" values={bins.map(b => b.hours)} />
  </section>;
}

function Section({ title, control, children }: { title: string; control?: ReactNode; children: ReactNode }) {
  return <section data-setting={title}>
    <header><h2>{title}</h2>{control}</header>
    <div className="settings-card">{children}</div>
  </section>;
}

function shade(value: number, heat = false) {
  const mix = heat ? 8 + 92 * Math.sqrt(value) : Math.ceil(Math.sqrt(value) * 4) * 25;
  return { background: `color-mix(in srgb, ${teal} ${mix}%, ${heat ? "var(--activity-card)" : "var(--activity-empty)"})` };
}

function Legend({ heat = false }) {
  const tr = useTranslate();
  return <span className="activity-key">{tr("Less")}{[0,1,2,3,4].map(i => <i key={i} style={shade((i / 4) ** 2, heat)} />)}{tr("More")}</span>;
}

function positionTileHint(event: PointerEvent<HTMLDivElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  const x = Math.max(90, Math.min(window.innerWidth - 90, rect.left + rect.width / 2));
  event.currentTarget.style.setProperty("--hint-x", x + "px");
  event.currentTarget.style.setProperty("--hint-y", (rect.top > 48 ? rect.top - 36 : rect.bottom + 6) + "px");
}

export function Calendar({ annual }: Pick<Report, "annual">) {
  const tr = useTranslate();
  const offset = new Date(annual[0].at).getDay();
  const columns = Math.ceil((offset + annual.length) / 7);
  const max = Math.max(1, ...annual.map(d => d.count));
  const total = annual.reduce((n, d) => n + d.count, 0);
  return <Section title={tr("Contribution")}>
    <div className="activity-overflow">
      <div className="activity-calendar" style={{ gridTemplateColumns: `30px repeat(${columns}, minmax(0,1fr))` }}>
        {["Mon","Wed","Fri"].map((s, i) => <span key={s} style={{ gridArea: `${3 + 2*i} / 1` }}>{s}</span>)}
        {annual.map(({ at, count }, i) => {
          const col = 2 + Math.floor((i + offset) / 7);
          const row = (i + offset) % 7 + 2;
          const text = date(at) + " · " + count + (count === 1 ? " touch" : " touches");
          return <Fragment key={at}>
            {(!i || (new Date(at).getDate() === 1 && col <= columns && col > 3)) &&
              <span style={{ gridArea: "1 / " + col }}>{month(at)}</span>}
            <div aria-label={text} className="activity-tile" onPointerEnter={positionTileHint} style={{ gridArea: row + " / " + col, ...shade(count / max) }} />
          </Fragment>;
        })}
      </div>
    </div>
    <footer>
      <Tooltip><TooltipTrigger asChild>
        <span tabIndex={0}>{total.toLocaleString()} {total === 1 ? tr("touch") : tr("touches")} {tr("in the last 365 days")}</span>
      </TooltipTrigger><TooltipContent className="max-w-64">
        {tr("Each completed turn or review counts as one touch. Each Mac automatically shares hourly totals and linked PR activity with the selected organization.")}
      </TooltipContent></Tooltip>
      <Legend />
    </footer>
  </Section>;
}

export function Heatmap({ heat }: Pick<Report, "heat">) {
  const tr = useTranslate();
  const max = Math.max(0.001, ...heat);
  return <Section title={tr("Agent hours by weekday and hour")}>
    <div className="activity-overflow"><div className="activity-heat">
      {weekdays.map((d, i) => <span key={d} style={{ gridArea: `${i+1} / 1` }}>{d}</span>)}
      {heat.map((v, i) => <div key={i} className="activity-tile" onPointerEnter={positionTileHint} style={shade(v / max, true)}
        aria-label={weekdays[Math.floor(i/24)] + " " + clock(i%24) + ":00 · " + hours(v)} />)}
      {[0,3,6,9,12,15,18,21,23].map(h => <span key={h} style={{ gridArea: `8 / ${h+2}` }}>{clock(h)}</span>)}
    </div></div>
    <Legend heat />
  </Section>;
}

type Series = { label: string; color: string; values: number[] };
function breakdown(report: Report, key: "authors" | "others" | "agents" | "responders" | "triggers", names: Map<string,string>, suffix = "") {
  const ids = new Set(report.bins.flatMap(b => [...b[key].keys()]));
  return [...ids].map((id,i) => ({ label: (names.get(id) ?? id) + suffix, color: key === "others" ? [red, "#f19c73", "#ff81a8", "#db734b"][i % 4] : palette[i % palette.length],
    values: report.bins.map(b => b[key].get(id) ?? 0) }));
}

export function Chart({ title, report, names, kind }: {
  title: string; report: Report; names: Map<string,string>; kind: "pulls" | "loops" | "hours";
}) {
  const tr = useTranslate();
  const initial = kind === "loops" ? "By trigger" : "Total";
  const [mode, setMode] = useState<string>(initial);
  const byMember = mode === "By member";
  const { bins } = report;
  let series: Series[];
  if (kind === "pulls") series = byMember ? [
    ...breakdown(report, "authors", names, " · with Carbon"), ...breakdown(report, "others", names, " · without Carbon"),
  ] : [{ label: tr("With Carbon"), color: teal, values: bins.map(b => b.merged) },
    { label: tr("Without Carbon"), color: red, values: bins.map(b => b.without) }];
  else if (kind === "loops") series = breakdown(report, byMember ? "responders" : "triggers", names);
  else series = byMember ? breakdown(report, "agents", names) : [{ label: title, color: teal, values: bins.map(b => b.hours) }];
  const empty = !series.length || !series.some(s => s.values.some(Boolean));
  return <Section title={title} control={<Choice label={title} value={mode} options={[initial, "By member"]} pick={setMode} />}>
    {empty ? <div className="activity-empty">{tr("No")} {kind === "pulls" ? tr("merged pull requests") : title.toLowerCase()} {tr("in selected period")}</div> :
      <Plot report={report} series={series} line={kind === "pulls"} duration={kind === "hours"} legend={kind !== "hours" || byMember} />}
  </Section>;
}

function Plot({ report, series, line, duration, legend }: {
  report: Report; series: Series[]; line: boolean; duration: boolean; legend: boolean;
}) {
  const tr = useTranslate();
  const { bins, hourly, first } = report;
  const [hover, setHover] = useState<number>();
  const peak = Math.max(...bins.map((_,i) => series.reduce((v,s) => line ? Math.max(v,s.values[i]) : v + s.values[i], 0)));
  const scale = 10 ** Math.floor(Math.log10(peak / 4));
  const rawStep = scale * ([1,2,2.5,5,10].find(n => n * scale * 4 >= peak) ?? 10);
  const step = duration ? rawStep : Math.ceil(rawStep);
  const max = step * 4;
  const label = (at: number) => hourly ? clock(new Date(at).getHours()) + ":00" : date(at);
  const stride = Math.ceil(bins.length / 15);
  const point = (i: number) => (line && bins.length > 1 ? i / (bins.length-1) : (i+0.5) / bins.length) * 100;
  const marker = bins.reduce((idx,b,i) => b.at <= first ? i : idx, -1);
  const tick = (v: number) => duration && max < 1 / 60 ? number(v * 3600) + "s" :
    duration && max < 1 ? number(v * 60) + "m" : number(v) + (duration ? "h" : "");
  return <div className="activity-chart">
    <div className="activity-plot" style={{ height: line ? 174 : 126 }}
      onPointerLeave={() => setHover(undefined)} onPointerMove={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        const ratio = (event.clientX - rect.left) / rect.width;
        setHover(Math.max(0, Math.min(bins.length-1, line ? Math.round(ratio * (bins.length-1)) : Math.floor(ratio * bins.length))));
      }}>
      {[0,1,2,3,4].map(i => <div key={i} className="activity-rule" style={{ bottom: i * 25 + "%" }}>
        <span>{tick(step * i)}</span>
      </div>)}
      {line && marker >= 0 && marker < bins.length - 1 && <div className="activity-marker" style={{ left: point(marker) + "%" }}>
        <span style={point(marker) < 40 ? { left: 5 } : { right: 5 }}>{tr("First Carbon activity")}</span>
      </div>}
      {line ? <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden>
        {series.map((s,i) => <path key={i} d={curve(s.values, max)} stroke={s.color} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />)}
      </svg> : bins.map((b,i) => <div className="activity-bar" key={b.at}>
        {series.map((s,j) => <i key={j} style={{ height: 100 * s.values[i] / max + "%", background: s.color }} />)}
      </div>)}
      {bins.map((b,i) => (i === bins.length-1 || (i % stride === 0 && i < bins.length - stride)) &&
        <span key={i} className={"activity-axis tick-" + (i % (4*stride) / stride)} style={{ left: point(i) + "%" }}>{label(b.at)}</span>)}
      {hover !== undefined && bins[hover] && <div className="activity-hover" style={{ left: point(hover) + "%", transform: point(hover) > 50 ? "translateX(-100%)" : undefined }}>
        {label(bins[hover].at)}{series.map((s,i) => <div key={i}><i style={{ background: s.color }} />{s.label} {duration ? hours(s.values[hover]) : s.values[hover]}</div>)}
      </div>}
    </div>
    {legend && <div className="activity-legend">{series.map((s, i) => <span key={i}><i style={{ background: s.color }} />{s.label}</span>)}</div>}
    <table className="sr-only"><thead><tr><th>{tr("Time")}</th>{series.map((s,i) => <th key={i}>{s.label}</th>)}</tr></thead>
      <tbody>{bins.map((b,i) => <tr key={i}><th>{label(b.at)}</th>{series.map((s,j) => <td key={j}>{duration ? hours(s.values[i]) : s.values[i]}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}
