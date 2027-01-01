import { useTranslate } from "@/lib/i18n";
import { useId, useState } from "react";
import { date, format, labels, month, Segments } from "./controls";
import { shift, type Group, type Metric, type Report } from "./report";

const colors = ["#00a397", "#df6368", "#248dd4", "#c78500", "#796cdb", "#c3579d", "#73a342", "#5981af"];
const orange = ["#ea7a2e", "#f5a15f", "#c55d1a", "#ffc08f", "#a04a14"];
const cyan = ["#1bb6d4", "#6dd6ea", "#0b8ca6", "#a5e8f4", "#08697d"];
// Orange and cyan are reserved for model families, so the others never borrow them.
const others = ["#df6368", "#796cdb", "#c3579d", "#73a342", "#5981af"];

/** Claude models take a shade of orange and ChatGPT models a shade of cyan, so a family reads the same in every chart. */
function modelColors(keys: string[]) {
  const seen = { claude: 0, gpt: 0, other: 0 };
  return keys.map(key => {
    if (/^claude|opus|sonnet|haiku|fable/i.test(key)) return orange[seen.claude++ % orange.length];
    if (/^(gpt|codex|o\d|chatgpt)/i.test(key)) return cyan[seen.gpt++ % cyan.length];
    return others[seen.other++ % others.length];
  });
}
const label = { Total: "Total", Models: "Model", Members: "Member", "Private work": "Visibility", "Token type": "Token type", Machines: "Machine size", Type: "Type" };

function modelName(key: string) {
  const id = key.replace(/-\d{8}$/, "");
  const claude = /^claude-(haiku|opus|sonnet|fable)-(\d+)(?:[.-](\d+))?$/i.exec(id);
  if (claude) return "Claude " + claude[1][0].toUpperCase() + claude[1].slice(1) + " " + claude.slice(2).filter(Boolean).join(".");
  if (/^gpt-\d/.test(id)) return id.replace("gpt", "GPT").replace(/-([a-z])/g, (_, c) => " " + c.toUpperCase());
  return key;
}

function Chart({ data, metric, names, palette }: { data: Report; metric: Metric; names: string[]; palette: string[] }) {
  const tr = useTranslate();
  const [active, setActive] = useState<number>();
  const { bars, series, unit, end } = data;
  const max = bars.reduce((peak, [, bar]) => Math.max(peak, [...bar.values()].reduce((a, b) => a + b, 0)), 0);
  if (!max) return <p className="usage-empty">{tr("No")} {metric === "usd" ? tr("priced usage") : labels[metric].toLowerCase()} {tr("for this selection.")}</p>;
  const step = 10 ** (Math.floor(Math.log10(max)) - (max < 10 ? 1 : 0));
  const ceiling = Math.max(metric === "tokens" ? 4 : metric === "minutes" ? 0.4 : 0.04, Math.ceil(max / step) * step);
  const nth = Math.ceil(bars.length / 7);
  const covers = (i: number) => {
    const from = bars[i][0];
    if (unit !== "week") return unit === "month" ? month(from) : date(from);
    const last = date(i + 1 < bars.length ? shift(bars[i + 1][0], -1) : end);
    return last === date(from) ? last : date(from) + " – " + last;
  };
  return <div className="usage-chart">
    {[0, 1, 2, 3, 4].map(tick => <div key={tick} className="usage-gridline" style={{ bottom: tick * 25 + "%" }}>
      <span>{format(metric, ceiling * tick / 4).replace(/\.00$/, "")}</span>
    </div>)}
    {bars.map(([time, bar], i) => {
      const parts = series.flatMap(([key], j) => {
        const n = bar.get(key);
        return n ? [{ name: names[j], n, color: palette[j] }] : [];
      });
      const sum = parts.reduce((s, part) => s + part.n, 0);
      return <div key={time} className="usage-day" role="img" tabIndex={0}
        aria-label={[covers(i), format(metric, sum), ...parts.map(p => p.name + " " + format(metric, p.n))].join(", ")}
        onMouseEnter={() => setActive(time)} onMouseLeave={() => setActive(undefined)}
        onFocus={() => setActive(time)} onBlur={() => setActive(undefined)}
        onKeyDown={e => { if (e.key === "Escape") setActive(undefined); }}>
        {parts.map((p, index) => <div key={index} style={{ background: p.color, height: p.n / ceiling * 100 + "%" }} />)}
        {i % nth === 0 && <span className={i % (nth * 2) === 0 ? "usage-tick" : "usage-tick minor"}>{unit === "month" ? month(time) : date(time)}</span>}
        {active === time && <div className="usage-tip" style={{ left: Math.min(77, Math.max(23, (i + 0.5) * 100 / bars.length)) + "%" }}>
          <strong>{covers(i)} · {format(metric, sum)}</strong>
          {parts.slice(0, 6).map((p, j) => <div className="flex items-center gap-2" key={j}>
            <i style={{ background: p.color }} /><span className="mr-auto truncate">{p.name}</span>{format(metric, p.n)}
          </div>)}
          {parts.length > 6 && <span>+{parts.length - 6} {tr("more")}</span>}
        </div>}
      </div>;
    })}
  </div>;
}

export function Spend({ data, metric, metrics, select, group, groups, setGroup, name }: {
  data: Report; metric: Metric; metrics: Metric[]; select: (metric: Metric) => void;
  group: Group; groups: Group[]; setGroup: (group: Group) => void; name: (key: string) => string;
}) {
  const tr = useTranslate();
  const id = useId();
  const { total, series } = data;
  const hints = {
    minutes: "Weighted by machine size", usd: total.unpriced ? "Some models have no price" : "Estimated at provider rates",
    tokens: total.tokens ? Math.round(total.cached / total.tokens * 100) + "% read from cache" : "Includes cache reads",
  };
  const names = series.map(([key]) => group === "Models" ? modelName(key) : name(key));
  const palette = group === "Models" ? modelColors(series.map(([key]) => key)) : series.map((_, i) => colors[i % colors.length]);
  const columns = metrics.filter(m => group === "Token type" ? m === "tokens" :
    group === "Machines" || group === "Type" ? m === "minutes" : group !== "Models" || m !== "minutes");
  function values(row: typeof total) {
    return <>
      {columns.map(m => <td data-active={m === metric} key={m}>{format(m, row[m], row.unpriced)}</td>)}
      <td>{total[metric] ? Math.round(row[metric] / total[metric] * 100) + "%" : "—"}</td>
    </>;
  }
  return <div className="settings-card" data-setting="Usage breakdown">
    <div role="radiogroup" aria-label={tr("Usage metric")} className="usage-metrics">
      {metrics.map(m => <label key={m}>
        <input type="radio" name={id} checked={m === metric} onChange={() => select(m)} aria-label={labels[m]} />
        {labels[m]}<strong>{format(m, total[m], total.unpriced)}</strong>{hints[m]}
      </label>)}
    </div>
    <div className="usage-plot">
      <div className="usage-line">
        <p>{labels[metric]} {tr("per")} {data.unit}{group !== "Total" && (tr(", by") + " ") + label[group].toLowerCase()}</p>
        <Segments label={tr("Group by")} values={groups} value={group} change={setGroup} />
      </div>
      <Chart data={data} metric={metric} names={names} palette={palette} />
    </div>
    <div className="usage-table"><table aria-label={tr("Usage breakdown")}>
      <thead><tr><th>{label[group]}</th>{columns.map(m => <th data-active={m === metric} key={m}>{labels[m]}</th>)}<th>{tr("Share")}</th></tr></thead>
      <tbody>
        <tr className="usage-summary"><th>{tr("All")}</th>{values(total)}</tr>
        {group !== "Total" && series.map(([key, row], i) => <tr key={key}>
          <th><i style={{ background: row[metric] ? palette[i] : "var(--muted-foreground)" }} />{names[i]}</th>{values(row)}
        </tr>)}
      </tbody>
    </table></div>
  </div>;
}
