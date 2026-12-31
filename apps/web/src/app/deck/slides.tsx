import type { ReactNode } from "react";
import { ClaudeGlyph } from "@/components/ClaudeGlyph";
import { GrokGlyph } from "@/components/GrokGlyph";
import { OpenAIGlyph } from "@/components/OpenAIGlyph";
import { OrbMark } from "@/components/Wordmark";
import { REPO } from "@/lib/links";
import { BrainGlyph } from "./BrainGlyph";
import { BrainWindow } from "./BrainWindow";
import { CanvasWindow } from "./CanvasWindow";
import { count, money, pct } from "./format";
import { Molecule } from "./Molecule";
import { Stack } from "./Stack";
import { CloudWindow, WorkspaceWindow } from "./Windows";
import {
  ASSUMPTIONS, BOOTSTRAP, BOOTSTRAP_CASES, BOOTSTRAP_RUNWAY, CAP_TABLE, ENTERPRISE, INFRA_PER_USER, PLANS, RESULTS, SCENARIOS, YEARS, enterpriseShare, lifetimeValue, marginRange,
  type BootstrapCase, type BootstrapMonth, type ScenarioId, type YearResult,
} from "./model";
import s from "./slides.module.css";

export type Slide = { id: string; chapter: string; render: () => ReactNode };

const REPORT = "Carbon ADE market research, December 2026";

function Title({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <h2 className={s.title} data-wide={wide || undefined}>{children}</h2>;
}

function Lead({ children }: { children: ReactNode }) {
  return <p className={s.lead}>{children}</p>;
}

function Source({ children }: { children: ReactNode }) {
  return <p className={s.source}>{children}</p>;
}

function Tag({ kind = "proposal" }: { kind?: "proposal" | "placeholder" | "assumption" | "development" }) {
  const text = { proposal: "Proposal", placeholder: "Placeholder", assumption: "Assumption", development: "In development" }[kind];
  return <span className={s.tag} data-kind={kind}>{text}</span>;
}

/// One cell of the feature matrix: a filled dot, a half dot, or a dash.
/// One step of the plan: its card, and what it looks like beside it.
function Step({ no, when, title, tone, visual, children }: {
  no: ReactNode; when: ReactNode; title: string; tone?: "wash" | "ink"; visual: ReactNode; children: ReactNode;
}) {
  return (
    <div className={s.path}>
      <div className={s.step} data-tone={tone}>
        <span className={s.stepNo}>{no}</span>
        <p className={s.stepWhen}>{when}</p>
        <p className={s.stepTitle}>{title}</p>
        <p className={s.stepText}>{children}</p>
      </div>
      {visual}
    </div>
  );
}

/// A week of merged pull requests, a dot each: solid up to the low end of the
/// range, faint up to the high end. Both weeks share one dot size, so their
/// areas compare.
function Week({ name, low, high, columns, carbon }: { name: string; low: number; high: number; columns: number; carbon?: boolean }) {
  const pitch = 17.6;
  const radius = 5.2;
  const rows = Math.ceil(high / columns);
  return (
    <div className={s.week} data-carbon={carbon || undefined}>
      <p className={s.cardTitle}>{name}</p>
      <p className={s.weekCount}>{low}–{high}</p>
      <p className={s.weekUnit}>merged pull requests a week</p>
      <svg width={(columns - 1) * pitch + radius * 2} height={(rows - 1) * pitch + radius * 2} aria-hidden>
        {Array.from({ length: high }, (_, i) => (
          <circle key={i} cx={(i % columns) * pitch + radius} cy={Math.floor(i / columns) * pitch + radius} r={radius} opacity={i < low ? 1 : 0.3} />
        ))}
      </svg>
    </div>
  );
}

/// Each product's own mark on the competitor map; a string is a file in `/deck/logos`.
const MAP: { name: string; x: number; y: number; logo: string | ((props: { className?: string }) => ReactNode); carbon?: boolean; labelLeft?: boolean }[] = [
  { name: "Carbon", x: 7, y: 9, logo: OrbMark, carbon: true },
  { name: "Wonder", x: 7, y: 8, logo: "wonder.svg" },
  { name: "pen.dev", x: 8, y: 7, logo: "pencil.png" },
  { name: "Figma", x: 4, y: 8, logo: "figma.svg", labelLeft: true },
  { name: "Orca", x: 10, y: 5, logo: "orca.png", labelLeft: true },
  { name: "T3 Code", x: 8, y: 2, logo: "t3.png", labelLeft: true },
  { name: "Emdash", x: 9, y: 2, logo: "emdash.svg" },
  { name: "Capy", x: 8, y: 3, logo: "capy.svg" },
  { name: "Claude Code", x: 1, y: 5, logo: ClaudeGlyph },
  { name: "Codex app", x: 1, y: 6, logo: OpenAIGlyph },
  { name: "Grok Build", x: 3, y: 2, logo: GrokGlyph },
  { name: "Antigravity", x: 3, y: 3, logo: "antigravity.svg" },
];

function Mark({ v }: { v: string }) {
  if (v === "y") return <span className={s.dot} aria-label="Yes" />;
  if (v === "p") return <span className={s.half} aria-label="Partial" />;
  if (v === "n") return <span className={s.dash} aria-label="No">—</span>;
  return <span className={s.cellText}>{v}</span>;
}

/// One case's three years, from the main plan or the bootstrap branch.
type Case = { id: ScenarioId; name: string; results: readonly YearResult[] };
type Row = { label: string; get: (r: YearResult) => string; strong?: boolean; sub?: boolean };

const MAIN_CASES: readonly Case[] = SCENARIOS.map((sc) => ({ id: sc.id, name: sc.name, results: RESULTS[sc.id] }));

/// The three statements share one layout: a row per line, a column per year,
/// the cases side by side.
function Statement({ rows, cases = MAIN_CASES }: { rows: Row[]; cases?: readonly Case[] }) {
  return (
    <table className={s.stmt} data-dense={rows.length > 14 || undefined}>
      <thead>
        <tr>
          <th />
          {cases.map((sc) => (
            <th key={sc.id} colSpan={YEARS.length} className={s.scenarioHead} data-goal={sc.id === "goal" || undefined}>{sc.name}</th>
          ))}
        </tr>
        <tr>
          <th />
          {cases.flatMap((sc) => YEARS.map((y, i) => (
            <th key={`${sc.id}${y}`} className={s.yearHead} data-first={i === 0 || undefined}>{y}</th>
          )))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.label} data-strong={row.strong || undefined} data-sub={row.sub || undefined}>
            <th scope="row">{row.label}</th>
            {cases.flatMap((sc) => sc.results.map((r, i) => (
              <td key={`${sc.id}${r.year}`} data-first={i === 0 || undefined} data-goal={sc.id === "goal" || undefined}>
                {row.get(r)}
              </td>
            )))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/// Year-end ARR per scenario on a log scale, so the low case stays readable
/// beside the high case's $230M.
function ArrChart() {
  const W = 720, H = 400, left = 64, bottom = 34, top = 16;
  const min = Math.log10(5e5), max = Math.log10(3e8);
  const y = (v: number) => top + (H - top - bottom) * (1 - (Math.log10(v) - min) / (max - min));
  const group = (W - left) / 3;
  const bar = 34;
  const ticks = [1e6, 1e7, 1e8];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={s.chart} role="img" aria-label="Year-end ARR by scenario, log scale">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={left} x2={W} y1={y(t)} y2={y(t)} className={s.grid} />
          <text x={left - 10} y={y(t) + 5} textAnchor="end" className={s.axis}>${t / 1e6}M</text>
        </g>
      ))}
      {YEARS.map((year, yi) => (
        <g key={year}>
          {SCENARIOS.map((sc, si) => {
            const v = sc.years[yi].ssArr + sc.years[yi].entArr;
            const x = left + group * yi + (group - bar * 4 - 18) / 2 + si * (bar + 6);
            return (
              <g key={sc.id}>
                <rect x={x} y={y(v)} width={bar} height={H - bottom - y(v)} rx={4} className={s.bar} data-scenario={sc.id} />
                <text x={x + bar / 2} y={y(v) - 7} textAnchor="middle" className={s.barLabel}>{money(v).replace(".0M", "M")}</text>
              </g>
            );
          })}
          <text x={left + group * yi + group / 2} y={H - 8} textAnchor="middle" className={s.axis}>{year}</text>
        </g>
      ))}
    </svg>
  );
}

/// One measure over the three years, a line per scenario, named at its 2029 end.
/// Log scale, like the ARR chart, so the low case stays readable.
function ScenarioLines({ title, get, min, max, ticks, cases = MAIN_CASES }: {
  title: string; get: (r: YearResult) => number; min: number; max: number; ticks: number[]; cases?: readonly Case[];
}) {
  const W = 690, H = 232, left = 58, right = 150, top = 12, bottom = 30;
  const lo = Math.log10(min), hi = Math.log10(max);
  const x = (i: number) => left + 24 + ((W - left - right - 36) * i) / (YEARS.length - 1);
  // Rounded: the last digits of a log differ between the server and the browser, which breaks hydration.
  const y = (v: number) => Math.round((top + (H - top - bottom) * (1 - (Math.log10(v) - lo) / (hi - lo))) * 10) / 10;
  const lines = cases.map((sc) => ({ id: sc.id, name: sc.name, values: sc.results.map(get) }));
  // Two cases can end within a few pixels of each other, so each label keeps a line's height from the one below.
  const labels = lines.map((line) => ({ id: line.id, y: y(line.values[2]) })).sort((a, b) => b.y - a.y);
  labels.forEach((label, i) => { if (i) label.y = Math.min(label.y, labels[i - 1].y - 19); });
  return (
    <div>
      <p className={s.cardTitle}>{title}</p>
      <svg viewBox={`0 0 ${W} ${H}`} className={s.chart} role="img" aria-label={`${title} by scenario, 2027 to 2029, log scale`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={left} x2={W - right} y1={y(t)} y2={y(t)} className={s.grid} />
            <text x={left - 10} y={y(t) + 5} textAnchor="end" className={s.axis}>{t < 1e6 ? `$${t / 1e3}k` : `$${t / 1e6}M`}</text>
          </g>
        ))}
        {YEARS.map((year, i) => <text key={year} x={x(i)} y={H - 6} textAnchor="middle" className={s.axis}>{year}</text>)}
        {lines.map((line) => (
          <g key={line.id} className={s.line} data-scenario={line.id}>
            <polyline points={line.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
            {line.values.map((v, i) => (
              <circle key={YEARS[i]} cx={x(i)} cy={y(v)} r={4.5}><title>{`${line.name}, ${YEARS[i]}: ${money(v)}`}</title></circle>
            ))}
            <text x={x(2) + 16} y={labels.find((label) => label.id === line.id)!.y + 5} className={s.lineLabel}>
              {line.name} <tspan>{money(line.values[2])}</tspan>
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

function Legend() {
  return (
    <div className={s.legend}>
      {SCENARIOS.map((sc) => <span key={sc.id}><i data-scenario={sc.id} />{sc.name}</span>)}
    </div>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/// Month-end cash through the first year, when $2,500 is all there is.
function BootstrapCash() {
  const W = 690, H = 345, left = 58, right = 130, top = 12, bottom = 30;
  const lo = Math.log10(1e3), hi = Math.log10(2e6);
  const x = (i: number) => Math.round((left + 14 + ((W - left - right - 26) * i) / 11) * 10) / 10;
  const y = (v: number) => Math.round((top + (H - top - bottom) * (1 - (Math.log10(v) - lo) / (hi - lo))) * 10) / 10;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={s.chart} role="img" aria-label="Month-end cash in 2027 by case, log scale">
      {[1e3, 1e4, 1e5, 1e6].map((t) => (
        <g key={t}>
          <line x1={left} x2={W - right} y1={y(t)} y2={y(t)} className={s.grid} />
          <text x={left - 10} y={y(t) + 5} textAnchor="end" className={s.axis}>{t < 1e6 ? `$${t / 1e3}k` : "$1M"}</text>
        </g>
      ))}
      {MONTHS.map((m, i) => <text key={m} x={x(i)} y={H - 6} textAnchor="middle" className={s.axis}>{m}</text>)}
      {BOOTSTRAP_CASES.map((c) => {
        const cash = c.months.slice(0, 12).map((m) => m.cash);
        return (
          <g key={c.id} className={s.line} data-scenario={c.id}>
            <polyline points={cash.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
            {cash.map((v, i) => (
              <circle key={MONTHS[i]} cx={x(i)} cy={y(v)} r={4}><title>{`${c.name}, ${MONTHS[i]} 2027: $${count(v)}`}</title></circle>
            ))}
            <text x={x(11) + 14} y={y(cash[11]) + 5} className={s.lineLabel}>{c.name} <tspan>{money(cash[11])}</tspan></text>
          </g>
        );
      })}
    </svg>
  );
}

const PNL_ROWS: Row[] = [
  { label: "Revenue", get: (r) => money(r.revenue), strong: true },
  { label: "of which enterprise", get: (r) => money(r.entRevenue), sub: true },
  { label: "VM provider, AI credits, Brain, Neon, Cloudflare", get: (r) => money(-r.cogs) },
  { label: "Payment fees", get: (r) => money(-r.fees) },
  { label: "Gross profit", get: (r) => money(r.grossProfit), strong: true },
  { label: "Gross margin", get: (r) => pct(r.grossMargin), sub: true },
  { label: "R&D, net of research credit", get: (r) => money(-r.rnd) },
  { label: "Sales and marketing", get: (r) => money(-r.sm) },
  { label: "General and admin", get: (r) => money(-r.ga) },
  { label: "EBITDA", get: (r) => money(r.ebitda), strong: true },
  { label: "Corporate tax, France and US", get: (r) => money(-r.tax) },
  { label: "Net income", get: (r) => money(r.netIncome), strong: true },
  { label: "Tools and infra, included above", get: (r) => money(-(r.aiPlans + r.workspace + r.otherSoftware + r.ramp + r.neon + r.cloudflare)), sub: true },
  { label: "Headcount, year-end", get: (r) => count(r.headcount), sub: true },
];

const COST_ROWS: Row[] = [
  { label: "VM provider", get: (r) => money(r.machines) },
  { label: "AI credits", get: (r) => money(r.credits) },
  { label: "Carbon Brain", get: (r) => money(r.brain) },
  { label: "Neon database", get: (r) => money(r.neon) },
  { label: "Cloudflare", get: (r) => money(r.cloudflare) },
  { label: "Payment fees", get: (r) => money(r.fees) },
  { label: "Salaries", get: (r) => money(r.salaries) },
  { label: "Employer charges, after JEI", get: (r) => money(r.employerCharges - r.jei) },
  { label: "AI plans for the team", get: (r) => money(r.aiPlans) },
  { label: "Google Workspace", get: (r) => money(r.workspace) },
  { label: "Other software", get: (r) => money(r.otherSoftware) },
  { label: "Ramp", get: (r) => money(r.ramp) },
  { label: "Marketing", get: (r) => money(r.marketing) },
  { label: "Office and admin", get: (r) => money(r.office + r.delaware) },
  { label: "Total, before research credit", get: (r) => money(r.cogs + r.fees + r.opex + r.cir), strong: true },
];

const TAX_ROWS: Row[] = [
  { label: "Employer charges, France", get: (r) => money(r.employerCharges) },
  { label: "JEI relief on R&D staff", get: (r) => money(-r.jei) },
  { label: "Research tax credit (CIR)", get: (r) => money(-r.cir) },
  { label: "French corporate tax", get: (r) => money(r.frenchTax) },
  { label: "US federal tax", get: (r) => money(r.federalTax) },
  { label: "US state tax", get: (r) => money(r.stateTax) },
  { label: "Delaware franchise tax", get: (r) => money(r.delaware) },
  { label: "Taxes, net", get: (r) => money(r.employerCharges - r.jei - r.cir + r.frenchTax + r.federalTax + r.stateTax + r.delaware), strong: true },
  { label: "VAT and sales tax collected", get: (r) => money(r.vatCollected), sub: true },
  { label: "Owed at year-end", get: (r) => money(r.vatOwed), sub: true },
];

const BALANCE_ROWS: Row[] = [
  { label: "Cash", get: (r) => money(r.cash) },
  { label: "Receivables", get: (r) => money(r.receivables) },
  { label: "Research tax credit due", get: (r) => money(r.cirDue) },
  { label: "Total assets", get: (r) => money(r.totalAssets), strong: true },
  { label: "Payables", get: (r) => money(r.payables) },
  { label: "Deferred revenue", get: (r) => money(r.deferred) },
  { label: "VAT and sales tax owed", get: (r) => money(r.vatOwed) },
  { label: "Total liabilities", get: (r) => money(r.totalLiabilities), strong: true },
  { label: "Paid-in capital", get: (r) => money(r.paidIn) },
  { label: "Retained earnings", get: (r) => money(r.retained) },
  { label: "Total equity", get: (r) => money(r.totalEquity), strong: true },
  { label: "Liabilities and equity", get: (r) => money(r.totalLiabilities + r.totalEquity), sub: true },
];

const CASH_ROWS: Row[] = [
  { label: "Net income", get: (r) => money(r.netIncome) },
  { label: "Change in working capital", get: (r) => money(r.dWorkingCapital) },
  { label: "Cash from operations", get: (r) => money(r.cfo), strong: true },
  { label: "Cash from investing", get: () => "$0", sub: true },
  { label: "Cash from financing", get: (r) => money(r.cff) },
  { label: "Net change in cash", get: (r) => money(r.netCash), strong: true },
  { label: "Cash, year-end", get: (r) => money(r.cash), strong: true },
];

const bootLow = BOOTSTRAP_CASES[0];
const bootHigh = BOOTSTRAP_CASES[2];
const bootLowestCash = Math.min(...BOOTSTRAP_CASES.flatMap((c) => c.months.map((m) => m.cash)));
/// "Feb 2028" for the first month of a case that passes the test.
function firstMonth(c: BootstrapCase, test: (m: BootstrapMonth) => boolean) {
  const i = c.months.findIndex(test);
  return i < 0 ? "After 2029" : `${MONTHS[i % 12]} ${YEARS[Math.floor(i / 12)]}`;
}

const raised = `$${ASSUMPTIONS.financing / 1e6}M`;
/// Months the opening cash and the raise would cover a year's spending on team, tools, marketing and office.
function monthsFunded(r: YearResult) {
  return (ASSUMPTIONS.openingCash + ASSUMPTIONS.financing) / ((r.opex + r.cir) / 12);
}
/// "3 to 10" across a set of cases.
function range(cases: readonly Case[], get: (c: readonly YearResult[]) => number, format: (n: number) => string) {
  const values = cases.map((c) => get(c.results));
  return `${format(Math.min(...values))} to ${format(Math.max(...values))}`;
}

const goal = RESULTS.goal;
const goalYears = SCENARIOS.find((sc) => sc.id === "goal")!.years;
const goal2029 = goalYears[2];
const lowestCash = SCENARIOS.flatMap((sc) => RESULTS[sc.id].map((r) => ({ name: sc.name, year: r.year, cash: r.cash })))
  .reduce((a, b) => (b.cash < a.cash ? b : a));
const selfServeMargin = 1 - goal2029.ssCost.machines - goal2029.ssCost.credits - goal2029.ssCost.brain
  - ASSUMPTIONS.paymentFees - INFRA_PER_USER / goal2029.arpu;
const entMargin = marginRange(ENTERPRISE).reduce((sum, m) => sum + m, 0) / 2 - ASSUMPTIONS.paymentFees
  - (INFRA_PER_USER * ASSUMPTIONS.enterpriseSeats) / ENTERPRISE.price;
const ltvSelfServe = lifetimeValue(goal2029.arpu, selfServeMargin, ASSUMPTIONS.churn.selfServe);
const ltvEnterprise = lifetimeValue(ENTERPRISE.price, entMargin, ASSUMPTIONS.churn.enterprise);
/// "46–50%", low end first.
const marginText = (offer: Parameters<typeof marginRange>[0]) => {
  const [high, low] = marginRange(offer);
  return `${Math.round(low * 100)}–${pct(high)}`;
};
/// The research's serviceable market in 2029.
const SAM_2029 = 3.1e9;
const dollars = (n: number) => `$${n.toFixed(2)}`;

export const SLIDES: Slide[] = [
  {
    id: "cover", chapter: "Carbon",
    render: () => (
      <div className={s.cover}>
        <div className={s.coverText}>
          <p className={s.kicker}>Business plan · December 2026</p>
          <h1 className={s.coverTitle}>Build what&apos;s next</h1>
          <p className={s.coverMeta}>Matthieu Duchatellier and Lucas Huang, founders · carbonhq.sh</p>
        </div>
        <Molecule size={560} />
      </div>
    ),
  },
  {
    id: "purpose", chapter: "Purpose",
    render: () => (
      <>
        <div className={s.statement}>
          <p className={s.statementText} data-size="hero">
            Carbon puts intelligence in everyone&apos;s hands, so anyone can build what they imagine.
          </p>
        </div>
      </>
    ),
  },
  {
    id: "workspace", chapter: "Purpose",
    render: () => (
      <Step no="01" when="The product core" title="A free, open-source workspace" visual={<WorkspaceWindow />}>
        Write code, design on a canvas and make documents and videos beside Claude Code, Codex, pi, Grok, Antigravity, fx, Mistral or any ACP agent.
      </Step>
    ),
  },
  {
    id: "cloud", chapter: "Purpose",
    render: () => (
      <Step no="02" when="The business today · 2027" title="Cloud plans for the agents" tone="wash" visual={<CloudWindow />}>
        The app stays free. Cloud plans sell machine minutes and AI credits from ${PLANS[0].price} a month, and enterprise plans follow in mid 2027. Carbon Brain, now in development, will join every plan.
      </Step>
    ),
  },
  {
    id: "stack", chapter: "Purpose",
    render: () => (
      <Step no="03" when="The business next · 2028+" title="Own infrastructure, gateway and models" tone="ink" visual={<Stack />}>
        Carbon&apos;s own machines under the cloud plans, an AI gateway that makes credits cheaper, then Carbon&apos;s own coding and design models.
      </Step>
    ),
  },
  {
    id: "problem", chapter: "Problem",
    render: () => (
      <>
        <Title>Agents write the code now. Running them has become the job, and it is a mess.</Title>
        <div className={s.grid4}>
          <div className={s.card}><p className={s.big}>61%</p><p className={s.cardTitle}>Many agents, many windows</p><p>of developers mix models, and 30% run two or more agents at once, each in its own terminal, app and subscription.</p></div>
          <div className={s.card}><p className={s.big}>40%+</p><p className={s.cardTitle}>Review is the bottleneck</p><p>of GitHub pull requests are now started by an agent. &ldquo;Validation is the bottleneck,&rdquo; users say, not generation.</p></div>
          <div className={s.card}><p className={s.big}>$2–5k</p><p className={s.cardTitle}>Costs run away</p><p>a month per developer is where Gartner sees AI coding bills heading, and agent vendors still ship no real cost controls.</p></div>
          <div className={s.card}><p className={s.big}>23%</p><p className={s.cardTitle}>Work spills past code</p><p>of Claude Code sessions are documents and analysis. Designs, docs and video live in other tools, far from the agents.</p></div>
        </div>
        <Source>Sources: GitHub Octoverse 2026; Stack Overflow 2026; Hacker News; Gartner, June 2026; Anthropic Economic Index, Dec 2026. Via {REPORT}.</Source>
      </>
    ),
  },
  {
    id: "today", chapter: "Problem",
    render: () => (
      <>
        <Title>How they cope today: five workarounds, each with a cost.</Title>
        <table className={s.table}>
          <thead><tr><th>Today&apos;s workaround</th><th>Who</th><th>What it costs them</th></tr></thead>
          <tbody>
            <tr><td>Terminal tabs, one agent CLI in each, worktrees by hand</td><td>Most multi-agent developers</td><td>No shared view of what each agent did; diffs, ports and branches tracked by memory</td></tr>
            <tr><td>The lab&apos;s own app: Claude Code desktop, the Codex app</td><td>Single-vendor users</td><td>One vendor&apos;s agent only, while 61% of developers mix models</td></tr>
            <tr><td>A code-only ADE: T3 Code, Orca, Emdash, Conductor</td><td>Early adopters</td><td>Design and docs stay elsewhere. Conductor was bought by Meta and shut its cloud on 20 Nov 2026</td></tr>
            <tr><td>Cloud agents: Capy, Codex cloud, Grok Build</td><td>Teams that can pay</td><td>Code leaves the machine, models are billed at API price, and work is locked to one cloud</td></tr>
            <tr><td>Figma, then screenshots pasted into an agent</td><td>Designers who code</td><td>Handoff by copy and paste; the design and the running code drift apart</td></tr>
          </tbody>
        </table>
        <Source>Sources: feature matrix and M&amp;A timeline in {REPORT}; SiliconANGLE, 4 Nov 2026.</Source>
      </>
    ),
  },
  {
    id: "value", chapter: "Solution",
    render: () => (
      <>
        <Title>One workspace for every agent and every kind of work.</Title>
        <div className={s.grid3}>
          <div className={s.card}><p className={s.cardKicker}>Any agent</p><p className={s.cardTitle}>Bring your own agents and subscriptions</p><p>Claude Code, Codex, pi, Grok, fx and any ACP agent side by side. Carbon runs the official, unmodified CLIs on the plans users already pay for.</p></div>
          <div className={s.card}><p className={s.cardKicker}>Beyond code</p><p className={s.cardTitle}>Design, documents and video beside the code</p><p>A design canvas with Figma import and React layers, Pages and slides, video, a browser per session, issues and pull requests.</p></div>
          <div className={s.card}><p className={s.cardKicker}>Always on</p><p className={s.cardTitle}>Work that keeps going</p><p>A background server keeps sessions running after the app quits. Atoms hold a role, a memory and routines; Board lets people and agents hand off work.</p></div>
        </div>
        <div className={s.beforeAfter}>
          <p><span>Before</span>Six terminals, three apps, a canvas in another window and a bill from each.</p>
          <p><span>With Carbon</span>One window that runs them all, shows what changed, and keeps running on a Mac, a Linux server or Carbon&apos;s cloud.</p>
        </div>
      </>
    ),
  },
  {
    id: "canvas", chapter: "Solution",
    render: () => (
      <>
        <Title wide>The canvas: a real design tool beside the agents and the code.</Title>
        <CanvasWindow />
        <Source>The canvas editor that ships in Carbon today, open on a sample design. Layers are real web elements, agents edit the same file, and designs export as code.</Source>
      </>
    ),
  },
  {
    id: "brain", chapter: "Solution",
    render: () => (
      <Step no={<BrainGlyph name="brain" className="size-28" />} when={<Tag kind="development" />} title="Carbon Brain: one memory for the team" visual={<BrainWindow />}>
        It syncs the company&apos;s documents, writes down short facts that each name their source, and answers every agent from them. Slack and similar apps are read live. Every cloud plan will include it.
      </Step>
    ),
  },
  {
    id: "example", chapter: "Solution",
    render: () => (
      <>
        <Title>What Carbon changed for Matthieu: at least five times as many pull requests merged.</Title>
        <div className={s.weeks}>
          <Week name="Before Carbon" low={70} high={80} columns={20} />
          <Week name="With Carbon" low={400} high={600} columns={50} carbon />
        </div>
        <Source>One dot is one pull request; faint dots are the top of the range, which depends on their size. Founder&apos;s own count. Daily work moved to Carbon around 30 November 2026.</Source>
      </>
    ),
  },
  {
    id: "where", chapter: "Solution",
    render: () => (
      <>
        <Title>Where Carbon sits: between the people and the agents, above the models.</Title>
        <div className={s.stack}>
          <div className={s.layer}><span>People</span><p>Developers, designers and their teams</p><em>Board · issues · pull requests</em></div>
          <div className={s.layer} data-carbon><span>Carbon app</span><p>Chat, crew, changes, canvas, Pages, video, browser</p><em>macOS · Windows and Linux in beta · iOS</em></div>
          <div className={s.layer} data-carbon><span>Carbon server</span><p>Sessions, worktrees, Atoms, automations, the <code>carbon</code> CLI</p><em>Your Mac · a Linux box · Carbon Cloud</em></div>
          <div className={s.layer} data-next><span>Agent CLIs</span><p>Claude Code, Codex, pi, Grok Build, fx, any ACP agent</p><em>Official, unmodified binaries today · Carbon&apos;s own next</em></div>
          <div className={s.layer} data-next><span>Infrastructure</span><p>The machines cloud sessions run on, then the GPUs that serve models</p><em>A VM provider today · Carbon&apos;s own next</em></div>
          <div className={s.layer} data-next><span>Models</span><p>Anthropic, OpenAI, xAI, Google, Mistral, open weights</p><em>Users&apos; own plans today · Carbon gateway and models next</em></div>
        </div>
        <Source>Carbon owns the two blue layers today. The dashed layers are where the business goes next.</Source>
      </>
    ),
  },
  {
    id: "use-cases", chapter: "Solution",
    render: () => (
      <>
        <Title>Use cases.</Title>
        <div className={s.grid3}>
          {[
            ["Fan out a sprint", "Four Linear issues become four sessions, each on its own branch and worktree, each ending in a pull request."],
            ["Review across labs", "A Codex session reviews what Claude Code wrote, from its own checkout, and sends findings back."],
            ["Design to code", "Drag over a frame on the canvas, ask for a change, and watch the agent edit the layer, then export the code."],
            ["An always-on teammate", "An Atom watches the nightly build, posts to Board, and hands a fix to a new session when it fails."],
            ["Work with the laptop closed", "A Carbon Cloud machine keeps the dev server and agents running; the iPhone app checks in on them."],
            ["Docs and launch films", "Specs, slides and product videos made beside the code, by the same agents, linked to the same project."],
          ].map(([title, body], i) => (
            <div key={title} className={s.useCase}><span>{String(i + 1).padStart(2, "0")}</span><p className={s.cardTitle}>{title}</p><p>{body}</p></div>
          ))}
        </div>
      </>
    ),
  },
  {
    id: "history", chapter: "Why now",
    render: () => (
      <>
        <Title>Each wave of AI coding moved the work up a level. The next one is the workspace.</Title>
        <ol className={s.timeline}>
          <li><span>2021</span><p className={s.cardTitle}>Autocomplete</p><p>GitHub Copilot puts AI inside the editor, one line at a time.</p></li>
          <li><span>2023</span><p className={s.cardTitle}>AI editors</p><p>Cursor makes chatting with the codebase the default way to edit.</p></li>
          <li><span>2025</span><p className={s.cardTitle}>Agents in the terminal</p><p>Claude Code and Codex run whole tasks on their own. Claude Code passes $2.5B run rate by Feb 2026.</p></li>
          <li><span>2026</span><p className={s.cardTitle}>Parallel agents, and the labs buy in</p><p>ADEs appear. SpaceX buys Cursor for ~$60B, Meta buys Conductor, Cursor becomes Grok Build.</p></li>
          <li data-now><span>2027</span><p className={s.cardTitle}>The neutral workspace</p><p>The neutral seat is empty, and agent work has spread to design, documents and always-on agents.</p></li>
        </ol>
        <Source>Sources: Yahoo Finance (Anthropic Series G); CNBC; SiliconANGLE; Wikipedia: Anysphere. Via {REPORT}.</Source>
      </>
    ),
  },
  {
    id: "trends", chapter: "Why now",
    render: () => (
      <>
        <Title>The trends that make Carbon possible, and make it needed.</Title>
        <div className={s.trends}>
          {[
            ["Enterprise AI coding spend", "~$4B", "$34B", "2025 → Sep 2026, run rate", "Menlo Ventures"],
            ["Developers using AI agents", "31%", "59%", "mid-2025 → Apr 2026", "Stack Overflow"],
            ["GitHub PRs started by an agent", "17%", "40%+", "Mar → Sep 2026", "Octoverse"],
            ["Codex weekly users", "0.6M", "5M+", "Jan → Jun 2026", "OpenAI"],
            ["Developers using 2+ models", "50%", "61%", "May → Sep 2026", "Octoverse"],
            ["Agents in the ACP registry", "new", "42–50+", "launched 28 Jan → late 2026", "Groundy"],
          ].map(([label, from, to, when, src]) => (
            <div key={label} className={s.trend}>
              <p className={s.trendLabel}>{label}</p>
              <p className={s.trendValues}><span>{from}</span><i>→</i><strong>{to}</strong></p>
              <p className={s.trendWhen}>{when} · {src}</p>
            </div>
          ))}
        </div>
        <Lead>Running a fixed capability gets ~13x cheaper every year (Epoch AI). That is what makes Carbon&apos;s own gateway and models affordable for a small company.</Lead>
        <Source>Via {REPORT}, trend indicators.</Source>
      </>
    ),
  },
  {
    id: "customer", chapter: "Market",
    render: () => (
      <>
        <Title>Who Carbon serves.</Title>
        <div className={s.grid3}>
          <div className={s.persona}>
            <p className={s.cardKicker}>Segment 1</p>
            <p className={s.cardTitle}>The multi-agent developer</p>
            <p className={s.personaNum}>6.1M <small>→ 11.7M in 2029</small></p>
            <ul className={s.list}><li>Professional, runs two or more agents at once</li><li>Drives Claude Code, Codex or another CLI Carbon supports</li><li>Already pays a lab $100–200 a month</li></ul>
          </div>
          <div className={s.persona}>
            <p className={s.cardKicker}>Segment 2</p>
            <p className={s.cardTitle}>The designer who codes, or will</p>
            <p className={s.personaNum}>0.45M <small>→ 1.1M in 2029</small></p>
            <ul className={s.list}><li>62% of designers vibe-code; 76% have used a coding agent</li><li>Lives in Figma today, ships prototypes with agents</li><li>Wants the canvas and the running code in one place</li></ul>
          </div>
          <div className={s.persona}>
            <p className={s.cardKicker}>Buyer from mid 2027</p>
            <p className={s.cardTitle}>The engineering team</p>
            <p className={s.personaNum}>906 <small>accounts in the 2029 goal</small></p>
            <ul className={s.list}><li>Needs shared cloud machines, admin and one bill</li><li>Buys custom compute: ~1.5M minutes for ~$1,000 a month</li><li>North America first, then Europe</li></ul>
          </div>
        </div>
        <Lead>North America is a fifth of the serviceable market but half the planned revenue; Europe brings 30%, the rest of the world 20%.</Lead>
        <Source>Sources: SlashData; JetBrains; Stack Overflow; Figma S-1; UX Tools, Spring 2026. Via {REPORT}.</Source>
      </>
    ),
  },
  {
    id: "sizing", chapter: "Market",
    render: () => (
      <>
        <Title>TAM $6.6B and SAM $1.6B today; SOM {money(goal[2].arr)} ARR by 2029.</Title>
        <div className={s.sizing}>
          <div className={s.rings} aria-hidden>
            <div className={s.ringTam}><span>TAM</span></div>
            <div className={s.ringSam}><span>SAM</span></div>
            <div className={s.ringSom}><span>SOM</span></div>
          </div>
          <div className={s.sizingRows}>
            <div className={s.sizingRow}>
              <p className={s.cardKicker}>TAM · top-down</p>
              <p className={s.sizingNum}>$5.1B <small>in 2026; $6.6B reconciled with bottom-up, $13.8B by 2029</small></p>
              <p className={s.calc}>$34.0B AI coding spend × 15% workspace share</p>
            </div>
            <div className={s.sizingRow}>
              <p className={s.cardKicker}>SAM · bottom-up</p>
              <p className={s.sizingNum}>$1.6B <small>in 2026, $3.1B by 2029</small></p>
              <p className={s.calc}>34.0M weekly agent users × 30% run 2+ agents × 60% use a CLI Carbon drives = 6.12M developers, + 0.45M designers = 6.57M × $240 a year</p>
            </div>
            <div className={s.sizingRow} data-som>
              <p className={s.cardKicker}>SOM · the goal</p>
              <p className={s.sizingNum}>{goal.map((r) => money(r.arr)).join(" → ")} <small>ARR, 2027–2029</small></p>
              <p className={s.calc}>{count(goal2029.subs)} self-serve subscribers at {dollars(goal2029.arpu)} a month + {count(goal2029.accts)} enterprise accounts at ${count(ENTERPRISE.price)} = {pct(goal[2].arr / SAM_2029, 1)} of the 2029 SAM</p>
            </div>
          </div>
        </div>
        <Source>Sources: Menlo Ventures 2026; SlashData; JetBrains; Figma S-1; subscribers and accounts from {REPORT}, at today&apos;s plan prices.</Source>
      </>
    ),
  },
  {
    id: "scenarios", chapter: "Market",
    render: () => (
      <>
        <Title>Four cases: Low still builds a business, and the goal needs bigger accounts.</Title>
        <div className={s.split}>
          <div>
            <ArrChart />
            <Legend />
          </div>
          <table className={s.table} data-compact>
            <thead><tr><th>2029</th><th>Subscribers</th><th>Enterprise</th><th>ARR</th><th>Enterprise share</th></tr></thead>
            <tbody>
              {SCENARIOS.map((sc) => {
                const y = sc.years[2];
                return (
                  <tr key={sc.id} data-goal={sc.id === "goal" || undefined}>
                    <th scope="row">{sc.name}</th>
                    <td>{count(y.subs)}</td>
                    <td>{count(y.accts)} at ${count(sc.entPrice)}</td>
                    <td>{money(y.ssArr + y.entArr)}</td>
                    <td>{pct(enterpriseShare(y))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Source>Low, Medium and High are forecasts; Goal is the plan. Counts are paying customers only, from {REPORT}; ARR is at today&apos;s plan prices.</Source>
      </>
    ),
  },
  {
    id: "competitors", chapter: "Competition",
    render: () => (
      <>
        <Title>Competitors: the labs, open-source ADEs, cloud agents and design tools.</Title>
        <div className={s.split}>
          <div className={s.landscape}>
            {[
              ["Labs' own apps", "Claude Code desktop, Codex app, Google Antigravity, Grok Build (formerly Cursor)", "One vendor's models, bundled free in $20–200 plans"],
              ["Open-source ADEs", "T3 Code, Orca, Emdash, Synara, Paseo, Nimbalyst", "Free, code only; Orca and T3 Code lead on stars"],
              ["Cloud and paid ADEs", "Capy, Paradev, Conductor (bought by Meta, shut)", "$20–200 a month for cloud machines"],
              ["Design tools", "Figma, Paper, pen.dev, Wonder", "Adding agents to their own canvas"],
            ].map(([group, names, note]) => (
              <div key={group} className={s.landscapeRow}><p className={s.cardTitle}>{group}</p><p>{names}</p><em>{note}</em></div>
            ))}
          </div>
          <figure className={s.mapFigure}>
          <div className={s.map}>
            <span className={s.mapTop}>↑ Code, design, docs</span>
            <span className={s.mapBottom}>↓ Code only</span>
            {MAP.map(({ name, x, y, logo: Logo, carbon, labelLeft }) => (
              <span key={name} className={s.point} data-carbon={carbon || undefined} data-left={labelLeft || undefined}
                style={{ left: `${8 + x * 8.4}%`, top: `${92 - y * 8.4}%` }}>
                {typeof Logo === "string" ? <img src={`/deck/logos/${Logo}`} alt="" /> : <Logo />}
                {name}
              </span>
            ))}
          </div>
          <figcaption className={s.mapAxis}><span>← One vendor&apos;s agent</span><span>Any agent →</span></figcaption>
          </figure>
        </div>
        <Source>Map: neutrality (one lab&apos;s agent → any agent) against scope (code only → code, design, docs and media), scored in {REPORT}.</Source>
      </>
    ),
  },
  {
    id: "matrix", chapter: "Competition",
    render: () => {
      const cols = ["Carbon", "T3 Code", "Orca", "Emdash", "Capy", "Claude Code desktop", "Codex app"];
      const rows: [string, string[]][] = [
        ["Any vendor's agent", ["y", "y", "y", "y", "y", "n", "n"]],
        ["Design canvas", ["y", "n", "p", "n", "n", "n", "n"]],
        ["Documents and video", ["y", "n", "n", "n", "n", "p", "p"]],
        ["Always-on agents, automations", ["y", "n", "y", "y", "y", "n", "y"]],
        ["Board for people and agents", ["y", "n", "n", "n", "n", "n", "n"]],
        ["Built-in browser", ["y", "n", "y", "y", "p", "n", "y"]],
        ["Remote and headless", ["y", "y", "y", "p", "y", "p", "y"]],
        ["Windows and Linux", ["Beta", "y", "y", "y", "y", "n", "p"]],
        ["Open source", ["Apache-2.0", "MIT", "MIT", "Apache-2.0", "n", "n", "CLI only"]],
        ["Paid tier", [`$${PLANS[0].price}–${PLANS[2].price}`, "n", "Enterprise", "Team", "$20–200", "Bundled", "Bundled"]],
      ];
      return (
        <>
          <Title>Feature by feature, Carbon is the only one that goes past code.</Title>
          <table className={s.matrix}>
            <thead><tr><th />{cols.map((c) => <th key={c} data-carbon={c === "Carbon" || undefined}>{c}</th>)}</tr></thead>
            <tbody>
              {rows.map(([label, cells]) => (
                <tr key={label}><th scope="row">{label}</th>{cells.map((v, i) => <td key={i} data-carbon={i === 0 || undefined}><Mark v={v} /></td>)}</tr>
              ))}
            </tbody>
          </table>
          <Source>● shipped · ◐ partial or in another form · — not offered or not documented. December 2026. {REPORT}.</Source>
        </>
      );
    },
  },
  {
    id: "advantages", chapter: "Competition",
    render: () => (
      <>
        <Title>Five advantages, each one hard for a lab or a code-only ADE to copy.</Title>
        <ol className={s.advantages}>
          <li><p className={s.cardTitle}>Neutral by construction</p><p>Carbon spawns the official, unmodified agent CLIs, the setup Anthropic&apos;s terms allow, so users keep their own subscriptions. No lab can be neutral about its rivals. Carbon&apos;s own agent CLI will be one choice among all the others.</p></li>
          <li><p className={s.cardTitle}>Beyond code</p><p>The only ADE with a design canvas, Pages, slides and video beside the agents. It opens a second market of designers who code.</p></li>
          <li><p className={s.cardTitle}>Always on</p><p>Sessions outlive the app, Atoms keep a memory and routines, and Board gives people and agents one place to hand off work.</p></li>
          <li><p className={s.cardTitle}>Cheaper compute</p><p>Machines run on Carbon&apos;s VM provider, which leaves a {pct(goal[2].grossMargin)} gross margin in 2029 with every Brain full. On a retail sandbox, every plan would lose money.</p></li>
          <li><p className={s.cardTitle}>Built to outlast</p><p>Apache-2.0 and local first. After Conductor, Bloop and Terragon shut down, &ldquo;it keeps working if we disappear&rdquo; is a reason to choose Carbon.</p></li>
        </ol>
      </>
    ),
  },
  {
    id: "lineup", chapter: "Product",
    render: () => (
      <>
        <Title>The product line-up.</Title>
        <div className={s.grid4}>
          <div className={s.card}>
            <p className={s.cardKicker}>Form factor</p>
            <ul className={s.list}><li>Desktop app: macOS; Windows and Linux in beta</li><li>Carbon server: runs headless on a Mac or a Linux box</li><li>Carbon for iPhone (early)</li><li>The <code>carbon</code> CLI, for people and agents</li><li>Carbon Cloud machines (paid plans)</li></ul>
          </div>
          <div className={s.card}>
            <p className={s.cardKicker}>Features</p>
            <ul className={s.list}><li>Sessions and crews, a worktree each</li><li>Changes, pull requests, Linear and GitHub issues</li><li>Design canvas: Figma import, vectors, React layers, code out</li><li>Spaces: Pages, slides, video</li><li>Atoms, Board, automations, browser, dictation</li><li>Carbon Brain: one memory for the team, in development</li></ul>
          </div>
          <div className={s.card}>
            <p className={s.cardKicker}>Architecture</p>
            <ul className={s.list}><li>Tauri 2 with a Rust core and a React UI</li><li>One event model maps every agent&apos;s wire format, so a new agent is one mapper</li><li>A background server owns the sessions; the app is its client</li><li>Remote servers over SSH, updated in place</li></ul>
          </div>
          <div className={s.card}>
            <p className={s.cardKicker}>Intellectual property</p>
            <ul className={s.list}><li>Apache-2.0 code: the moat is brand, design and pace, not the licence</li><li>The Carbon brand and the Carbon Sans typeface</li><li>Know-how across six agent protocols</li><li>Future: Carbon&apos;s agent CLI, infrastructure, gateway, coding and design models stay proprietary</li></ul>
          </div>
        </div>
      </>
    ),
  },
  {
    id: "roadmap", chapter: "Product",
    render: () => (
      <>
        <Title>Roadmap: the cloud and teams now, then the stack beneath.</Title>
        <ol className={s.roadmap}>
          <li data-done><span>Shipped · 2026</span><p className={s.cardTitle}>The workspace</p><p>Every agent in one app, a worktree per session, changes and PRs, issues, crew, browser, sessions that outlive the app, Linux servers, remote access, the CLI. Then a redesign and the Product Hunt launch.</p></li>
          <li data-now><span>Now</span><p className={s.cardTitle}>Cloud, teams and Carbon Brain</p><p>Simpler sign-in and machine sizes on Carbon Cloud. Projects, Pages, canvases and Atoms shared with a team. Carbon Brain in development: a team&apos;s documents, synced and ready for every agent.</p></li>
          <li><span>H1 2027</span><p className={s.cardTitle}>Cloud plans and every desktop</p><p>Plus, Pro and Max on a VM provider. Windows and Linux leave beta. Atoms, Board and the iPhone app go stable.</p></li>
          <li><span>Mid 2027</span><p className={s.cardTitle}>Enterprise plans and features</p><p>Custom compute minutes, admin and one bill. Shared Atoms, Carbon Mods, design alternatives.</p></li>
          <li><span>2028</span><p className={s.cardTitle}>Own infra and AI gateway</p><p>Carbon&apos;s own machines take over from the VM provider where they cost less. The gateway routes each request to the cheapest model that fits.</p></li>
          <li><span>2029</span><p className={s.cardTitle}>Carbon coding &amp; design models</p><p>Models trained by Carbon, served inside Carbon, as Cursor did with Composer.</p></li>
        </ol>
      </>
    ),
  },
  {
    id: "revenue", chapter: "Business model",
    render: () => (
      <>
        <Title>Free and open-source app, paid cloud.</Title>
        <div className={s.grid4}>
          <div className={s.card}><p className={s.cardKicker}>Open source · free</p><p className={s.cardTitle}>The app</p><p>Apache-2.0, every local feature, the user&apos;s own agent subscriptions. This is distribution, not revenue.</p></div>
          <div className={s.card} data-accent><p className={s.cardKicker}>Subscriptions · now</p><p className={s.cardTitle}>Cloud plans</p><p>Plus, Pro and Max sell machine minutes from a VM provider, AI credits and, once it ships, documents synced to Carbon Brain. In the goal: {pct(1 - enterpriseShare(goal2029))} of ARR in 2029.</p></div>
          <div className={s.card} data-accent><p className={s.cardKicker}>Enterprise · mid 2027</p><p className={s.cardTitle}>Custom compute</p><p>Minutes and credits sized per team, ~$1,000 a month on average. {goalYears.map((y) => pct(enterpriseShare(y))).join(" → ")} of ARR in the goal.</p></div>
          <div className={s.card} data-next><p className={s.cardKicker}>Next · 2028+</p><p className={s.cardTitle}>Infrastructure, gateway and models</p><p>Higher margin on owned machines and routed inference, then Carbon&apos;s own models. Not counted in any figure in this deck.</p></div>
        </div>
        <Lead>Users already pay a lab $100–200 a month. Carbon charges for what labs don&apos;t sell: machines that run any agent, at a price its VM provider makes possible.</Lead>
      </>
    ),
  },
  {
    id: "pricing", chapter: "Business model",
    render: () => (
      <>
        <Title>Pricing: machines, AI credits and a shared Brain.</Title>
        <div className={s.prices}>
          <div className={s.price}>
            <p className={s.cardTitle}>Free</p><p className={s.priceNum}>$0</p>
            <ul className={s.list}><li>The whole app, open source</li><li>Your Mac or your own servers</li><li>Your own agent subscriptions</li></ul>
          </div>
          {PLANS.map((p) => (
            <div key={p.name} className={s.price} data-accent={p.name === "Pro" || undefined}>
              <p className={s.cardTitle}>{p.name}</p><p className={s.priceNum}>${p.price}<small>/mo</small></p>
              <ul className={s.list}>
                <li>{count(p.minutes)} machine minutes, ~{count(p.minutes / 60)} hours on a small machine</li>
                <li>${p.credits} of AI credits</li>
                <li>{count(p.documents)} documents synced to Carbon Brain</li>
              </ul>
              <p className={s.margin}>Gross margin {marginText(p)}</p>
            </div>
          ))}
          <div className={s.price}>
            <p className={s.cardTitle}>Enterprise</p><p className={s.priceNum}>Custom</p>
            <ul className={s.list}><li>~1.5M minutes for ~$1,000/mo</li><li>AI credits worth the price</li><li>Documents sized to the team</li><li>From mid 2027</li></ul>
            <p className={s.margin}>Gross margin {marginText(ENTERPRISE)}</p>
          </div>
        </div>
        <Source>Carbon Brain is in development; its document limits and costs are proposals. Margins with AI credits fully used (they cost Carbon a tenth of face value), every document synced and 75–85% of machine minutes used. Minutes are weighted by machine size. Machine costs from {REPORT}.</Source>
      </>
    ),
  },
  {
    id: "ltv", chapter: "Business model",
    render: () => (
      <>
        <Title>Average account size and lifetime value.</Title>
        <div className={s.grid2}>
          <div className={s.card}>
            <p className={s.cardKicker}>Self-serve subscriber</p>
            <div className={s.kv}>
              <p><span>Average price, 2027 → 2029</span><strong>{dollars(goalYears[0].arpu)} → {dollars(goal2029.arpu)} a month</strong></p>
              <p><span>Plan mix, 2029</span><strong>{PLANS.map((p, i) => `${pct(goal2029.mix[i])} ${p.name}`).join(" · ")}</strong></p>
              <p><span>Gross margin after fees, hosting and Brain</span><strong>{pct(selfServeMargin)}</strong></p>
              <p><span>Monthly churn <Tag kind="assumption" /></span><strong>{pct(ASSUMPTIONS.churn.selfServe)}</strong></p>
              <p data-total><span>Lifetime value (gross profit)</span><strong>${count(ltvSelfServe)}</strong></p>
              <p><span>Most it can pay to win one, at 3:1</span><strong>${count(ltvSelfServe / 3)}</strong></p>
            </div>
          </div>
          <div className={s.card}>
            <p className={s.cardKicker}>Enterprise account</p>
            <div className={s.kv}>
              <p><span>Average price, goal</span><strong>$1,000 a month · $12,000 a year</strong></p>
              <p><span>Compute included</span><strong>1.5M minutes + $1,000 of credits</strong></p>
              <p><span>Gross margin after fees, hosting and Brain</span><strong>{pct(entMargin)}</strong></p>
              <p><span>Monthly churn <Tag kind="assumption" /></span><strong>{pct(ASSUMPTIONS.churn.enterprise, 1)}</strong></p>
              <p data-total><span>Lifetime value (gross profit)</span><strong>${count(ltvEnterprise)}</strong></p>
              <p><span>Most it can pay to win one, at 3:1</span><strong>${count(ltvEnterprise / 3)}</strong></p>
            </div>
          </div>
        </div>
        <Source>Lifetime value = monthly price × gross margin ÷ monthly churn. Churn rates are assumptions until Carbon has its own cohorts.</Source>
      </>
    ),
  },
  {
    id: "distribution", chapter: "Business model",
    render: () => (
      <>
        <Title>Distribution: open source brings them in, the cloud converts, teams expand.</Title>
        <div className={s.funnel}>
          {[
            ["Discover", "GitHub, Product Hunt (18 Dec), carbonhq.sh, docs, showcase, newsletter, X"],
            ["Adopt", "The free app, with the agent subscriptions they already pay for"],
            ["Convert", "In-app upgrade when a session needs a machine: run with the laptop closed, bigger machines, AI credits"],
            ["Expand", "Teams share Atoms and Board; founder-led enterprise sales from mid 2027, a first account executive in 2028"],
          ].map(([step, body], i) => (
            <div key={step} className={s.funnelStep}><span>{i + 1}</span><p className={s.cardTitle}>{step}</p><p>{body}</p></div>
          ))}
        </div>
        <div className={s.pipeline}>
          <p className={s.cardKicker}>Customer and pipeline list <Tag kind="placeholder" /></p>
          <table className={s.table} data-compact>
            <thead><tr><th>Account</th><th>Segment</th><th>Plan</th><th>Stage</th></tr></thead>
            <tbody>
              {[1, 2, 3].map((n) => (
                <tr key={n} data-placeholder><td>Design partner {n}</td><td>—</td><td>—</td><td>—</td></tr>
              ))}
            </tbody>
          </table>
          <p className={s.note}>Carbon is open source and in beta, with no paid plans live yet. This list fills in once cloud plans launch.</p>
        </div>
      </>
    ),
  },
  {
    id: "founder", chapter: "Team",
    render: () => (
      <>
        <Title>Founders and management.</Title>
        <div className={s.team}>
          <div className={s.founders}>
            <div className={s.founder}>
              <img className={s.portrait} src="/deck/matthieu.jpg" alt="" width={80} height={80} />
              <div>
                <p className={s.founderName}>Matthieu Duchatellier</p>
                <p className={s.cardKicker}>Founder and Head of Product</p>
                <ul className={s.list}>
                  <li>Built Carbon end to end and designed the Carbon Sans typeface</li>
                  <li>Co-founder and product designer, Wondertale, Oct 2024 – Dec 2026: helped clients bring in $3M of revenue and funding</li>
                  <li>Product marketing manager, Xllence, 2024–2025: grew traffic 210% across subsidiaries</li>
                  <li>Marketing manager, Avico, 2023–2024: owned the marketing campaigns and design for communications</li>
                  <li>Also built Forge, an agentic issue tracker, and Atrium, an agentic CRM</li>
                  <li>MSc Product Management and UX Design, SKEMA × Politecnico di Milano</li>
                </ul>
                <p className={s.note}>matthieu.pm · x.com/matthieu_pm · github.com/matthieu-pm</p>
              </div>
            </div>
            <div className={s.founder}>
              <img className={s.portrait} src="/deck/lucas.jpg" alt="" width={80} height={80} />
              <div>
                <p className={s.founderName}>Lucas Huang</p>
                <p className={s.cardKicker}>Founder and Head of Design</p>
                <ul className={s.list}>
                  <li>Designed Carbon&apos;s visual branding and built the website</li>
                  <li>Built an AI product to save and reproduce designs and animations directly in code</li>
                  <li>Freelance product designer, LuHu, 2023–2025</li>
                  <li>Founding designer, Hyperloop Global, 2022–2023: owned its design system, after a year as design lead</li>
                  <li>UX lead, mobile, VoGro, 2020–2021: led the mobile app from zero to MVP</li>
                  <li>MSc Product Management and UX Design, SKEMA × Politecnico di Milano</li>
                  <li>BA Global Business and Digital Arts, University of Waterloo</li>
                </ul>
                <p className={s.note}>itslucas.works · linkedin.com/in/lucasjlhuang</p>
              </div>
            </div>
          </div>
          <div className={s.hires}>
            <p className={s.cardKicker}>Open roles <Tag kind="placeholder" /></p>
            <div className={s.roles}>
              {["Chief Technology Officer", "Founding Sales, Global", "Founding Marketing, Global", "Founding engineer, Desktop", "Founding engineer, Cloud", "Founding engineer, Mobile", "Design engineer, canvas", "Developer community lead"].map((role) => (
                <div key={role} className={s.slot}>{role}</div>
              ))}
            </div>
          </div>
        </div>
      </>
    ),
  },
  {
    id: "raise", chapter: "Funding",
    render: () => (
      <>
        <Title wide>If we raise {raised}: hire from January 2027, with cash in reserve. <Tag /></Title>
        <div className={s.split}>
          <div>
            <p className={s.cardTitle}>What the money changes</p>
            <ul className={s.list}>
              <li>Salaries start in January 2027. The team ends the year at {range(MAIN_CASES, (c) => c[0].headcount, count)} people, against {range(BOOTSTRAP_CASES, (c) => c[0].headcount, count)} if we bootstrap.</li>
              <li>Marketing starts in the first year in every case: up to {money(Math.max(...MAIN_CASES.map((c) => c.results[0].marketing)))}, against {money(Math.max(...BOOTSTRAP_CASES.map((c) => c.results[0].marketing)))} if we bootstrap.</li>
              <li>A slow start is survivable. Revenue covers costs every year in the plan, so most of the {raised} stays in the bank.</li>
            </ul>
          </div>
          <table className={s.table} data-compact>
            <thead><tr><th />{MAIN_CASES.map((c) => <th key={c.id}>{c.name}</th>)}</tr></thead>
            <tbody>
              {([
                ["ARR, end of 2027", (c) => money(c[0].arr)],
                ["Team, end of 2027", (c) => count(c[0].headcount)],
                ["Lowest year-end cash", (c) => money(Math.min(...c.map((r) => r.cash)))],
                ["Months funded, no revenue", (c) => count(Math.floor(monthsFunded(c[0])))],
                ["ARR, end of 2029", (c) => money(c[2].arr)],
                ["Net income, 2029", (c) => money(c[2].netIncome)],
                ["Team, end of 2029", (c) => count(c[2].headcount)],
              ] as [string, (c: readonly YearResult[]) => string][]).map(([label, get]) => (
                <tr key={label}><th scope="row">{label}</th>{MAIN_CASES.map((c) => <td key={c.id}>{get(c.results)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className={s.callouts}>
          <p><strong>{money(RESULTS.mid[2].arr)}</strong> of ARR at the end of 2029 in the Medium case, against {money(BOOTSTRAP_CASES[1].results[2].arr)} if we bootstrap.</p>
          <p><strong>{count(Math.floor(monthsFunded(RESULTS.mid[0])))} months</strong> is how long the cash would pay the 2027 team, tools and marketing in the Medium case with no revenue at all.</p>
        </div>
        <Source>This is the main plan: the financials that follow assume {raised} arrives in 2027. The Bootstrap chapter shows the company without it, and assumes {pct(BOOTSTRAP.growth)} of the customers. The terms of the round are not set.</Source>
      </>
    ),
  },
  {
    id: "scenario-charts", chapter: "Financials",
    render: () => (
      <>
        <Title wide>Four scenarios, side by side: the goal reaches {money(goal[2].revenue)} of revenue in 2029.</Title>
        <div className={s.lineGrid}>
          <ScenarioLines title="Revenue" get={(r) => r.revenue} min={3e5} max={2e8} ticks={[1e6, 1e7, 1e8]} />
          <ScenarioLines title="Total costs, before research credit" get={(r) => r.cogs + r.fees + r.opex + r.cir} min={3e5} max={1.2e8} ticks={[1e6, 1e7, 1e8]} />
          <ScenarioLines title="Net income" get={(r) => r.netIncome} min={6e3} max={5e7} ticks={[1e4, 1e5, 1e6, 1e7]} />
          <ScenarioLines title="Cash, year-end" get={(r) => r.cash} min={1e6} max={1.2e8} ticks={[1e6, 1e7, 1e8]} />
        </div>
        <Source>Log scale: each gridline is ten times the one below. The next slides give every figure.</Source>
      </>
    ),
  },
  {
    id: "pnl", chapter: "Financials",
    render: () => (
      <>
        <Title wide>P&amp;L: profitable every year in every case, with hiring and marketing paced by revenue.</Title>
        <Statement rows={PNL_ROWS} />
      </>
    ),
  },
  {
    id: "costs", chapter: "Financials",
    render: () => (
      <>
        <Title wide>Costs: every line the company pays, from machines to the team&apos;s AI plans.</Title>
        <Statement rows={COST_ROWS} />
        <Source>Proposals. AI plans: Claude, Codex and Gemini at $200 a month each for engineers ({pct(ASSUMPTIONS.engineerShare)} of the team), Claude and Codex at $100 each for everyone else. AI credits cost a tenth of face value. Carbon Brain costs ${PLANS.map((p) => p.brain).join(", $")} a month on Plus, Pro and Max with every document synced, and ${ENTERPRISE.brain} per enterprise account. Neon ${count(ASSUMPTIONS.neon.fixed / 1000)}k a year + ${ASSUMPTIONS.neon.perUser.toFixed(2)} per user a month, Cloudflare ${count(ASSUMPTIONS.cloudflare.fixed / 1000)}k + ${ASSUMPTIONS.cloudflare.perUser.toFixed(2)}, an enterprise account counting as {ASSUMPTIONS.enterpriseSeats} users. Google Workspace ${ASSUMPTIONS.workspacePerUser} and Ramp Plus ${ASSUMPTIONS.rampPerUser} per user a month. Other software (GitHub, Linear, Figma) ${count(ASSUMPTIONS.otherSoftwarePerHead)} per person a year. Tools, Neon and Cloudflare are sized for 2027, then grow 3x a year in Low and 2x in the other cases.</Source>
      </>
    ),
  },
  {
    id: "taxes", chapter: "Financials",
    render: () => (
      <>
        <Title wide>Taxes: France&apos;s credits about cancel its payroll charges; the US taxes early, spreading French research over 15 years.</Title>
        <Statement rows={TAX_ROWS} />
        <Source>Proposal: a Delaware company sells; a French subsidiary employs the team and bills it costs + {pct(ASSUMPTIONS.tax.markup)}, so French corporate tax ({pct(ASSUMPTIONS.tax.franceRate)}) falls on that markup. Employer charges {pct(ASSUMPTIONS.tax.employerCharges)} of gross. JEI exempts ~{pct(ASSUMPTIONS.tax.jeiRate)} of R&D salaries, capped at €240,300 a year; CIR is {pct(ASSUMPTIONS.tax.cirRate)} of R&D staff cost + {pct(ASSUMPTIONS.tax.cirOverhead)}, refunded the next year. US: {pct(ASSUMPTIONS.tax.federalRate)} federal, ~{pct(ASSUMPTIONS.tax.stateRate)} state on the {pct(ASSUMPTIONS.tax.usRevenueShare)} US share, past losses capped at {pct(ASSUMPTIONS.tax.nolLimit)} of income, research done abroad amortized over {ASSUMPTIONS.tax.foreignResearchYears} years. VAT and sales tax are added to the price and passed on.</Source>
      </>
    ),
  },
  {
    id: "balance", chapter: "Financials",
    render: () => (
      <>
        <Title wide>Balance sheet: no debt, and customers&apos; prepayments fund growth.</Title>
        <Statement rows={BALANCE_ROWS} />
        <Source>Year-end. Monthly plans are paid upfront and enterprise pays yearly upfront, so deferred revenue grows with enterprise. France refunds each year&apos;s research credit the year after; VAT and sales tax are remitted quarterly. Enterprise invoices are paid within a month; suppliers are paid within a month.</Source>
      </>
    ),
  },
  {
    id: "cash", chapter: "Financials",
    render: () => (
      <>
        <Title wide>Cash flow: operations bring in cash every year, in all four cases.</Title>
        <Statement rows={CASH_ROWS} />
        <div className={s.callouts}>
          <p><strong>{money(lowestCash.cash)}</strong> is the lowest year-end cash of the four cases ({lowestCash.name}, {lowestCash.year}).</p>
          <p>A later round would fund Carbon&apos;s own infrastructure, gateway and models, which are not in these numbers.</p>
        </div>
      </>
    ),
  },
  {
    id: "cap-table", chapter: "Financials",
    render: () => (
      <>
        <Title wide>Cap table: the founding team owns a holding; employees and investors own shares in Carbon itself. <Tag /></Title>
        <div className={s.grid2}>
          <div>
            <p className={s.cardTitle}>The holding</p>
            <table className={s.table}>
              <thead><tr><th>Holder</th><th>Of the holding</th><th>Of Carbon, through it</th></tr></thead>
              <tbody>
                {CAP_TABLE.holding.map((row) => (
                  <tr key={row.holder}>
                    <th scope="row">{row.holder}</th>
                    <td>{pct(row.share)}</td>
                    <td>{pct(row.share * CAP_TABLE.company.holding, 1)}</td>
                  </tr>
                ))}
                <tr data-strong><th scope="row">Total</th><td>100%</td><td>{pct(CAP_TABLE.company.holding, 1)}</td></tr>
              </tbody>
            </table>
          </div>
          <div>
            <p className={s.cardTitle}>Carbon, the operating company</p>
            <table className={s.table}>
              <thead><tr><th>Holder</th><th>Of Carbon</th></tr></thead>
              <tbody>
                <tr><th scope="row">The holding</th><td>{pct(CAP_TABLE.company.holding)}</td></tr>
                <tr><th scope="row">Employees, option pool</th><td>{pct(CAP_TABLE.company.employees)}</td></tr>
                <tr><th scope="row">Investors, from the first round</th><td>—</td></tr>
                <tr data-strong><th scope="row">Total</th><td>100%</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        <div className={s.callouts}>
          <p>Investors and employees hold shares in Carbon, never in the holding.</p>
          <p>New shares for investors dilute the holding and the option pool, on that round&apos;s terms. The split inside the holding stays the same.</p>
        </div>
      </>
    ),
  },
  {
    id: "bootstrap", chapter: "Bootstrap",
    render: () => (
      <>
        <Title wide>Bootstrap: start 2027 with ${count(BOOTSTRAP.openingCash)}, raise nothing, and pay founders after ${BOOTSTRAP.salaryArr / 1e3}k ARR. <Tag kind="assumption" /></Title>
        <div className={s.split}>
          <div>
            <p className={s.cardTitle}>Cash at month-end, 2027</p>
            <BootstrapCash />
          </div>
          <table className={s.table} data-compact>
            <thead><tr><th />{BOOTSTRAP_CASES.map((c) => <th key={c.id}>{c.name}</th>)}</tr></thead>
            <tbody>
              {([
                ["ARR, end of 2027", (c) => money(c.results[0].arr)],
                [`Passes $${BOOTSTRAP.salaryArr / 1e3}k ARR`, (c) => firstMonth(c, (m) => m.arr >= BOOTSTRAP.salaryArr)],
                ["Founders' first salary", (c) => firstMonth(c, (m) => m.paid > 0)],
                ["First hire", (c) => firstMonth(c, (m) => m.headcount > BOOTSTRAP.founders)],
                ["Team, end of 2028", (c) => count(c.results[1].headcount)],
                ["Team, end of 2029", (c) => count(c.results[2].headcount)],
                ["ARR, end of 2029", (c) => money(c.results[2].arr)],
              ] as [string, (c: BootstrapCase) => string][]).map(([label, get]) => (
                <tr key={label}><th scope="row">{label}</th>{BOOTSTRAP_CASES.map((c) => <td key={c.id}>{get(c)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className={s.callouts}>
          <p><strong>${count(bootLowestCash)}</strong> is the lowest month-end cash, the same in all three cases: March 2027, just before paid plans start.</p>
          <p><strong>{BOOTSTRAP_RUNWAY} months</strong> is how long ${count(BOOTSTRAP.openingCash)} lasts with no revenue, so paid plans have to be live by April.</p>
        </div>
        <Source>Assumptions: {pct(BOOTSTRAP.growth)} of the main plan&apos;s customers in the same case; paid plans from April 2027, enterprise from July. Until salaries start, two founders spend ${BOOTSTRAP.lean.aiPlan} each a month on AI plans, ${ASSUMPTIONS.workspacePerUser} each on Google Workspace and ${BOOTSTRAP.lean.admin} on company admin. After that, marketing takes {pct(BOOTSTRAP.marketingShare)} of revenue, and each hire waits for ${ASSUMPTIONS.arrPerHead / 1e3}k of ARR per person and {BOOTSTRAP.reserveMonths} months of costs in the bank, up to {pct(BOOTSTRAP.teamShare)} of the main plan&apos;s team.</Source>
      </>
    ),
  },
  {
    id: "bootstrap-charts", chapter: "Bootstrap",
    render: () => (
      <>
        <Title wide>Bootstrap, side by side: {money(bootLow.results[2].revenue)} to {money(bootHigh.results[2].revenue)} of revenue in 2029, with no outside money.</Title>
        <div className={s.lineGrid}>
          {([
            ["Revenue", (r) => r.revenue],
            ["Total costs, before research credit", (r) => r.cogs + r.fees + r.opex + r.cir],
            ["Net income", (r) => r.netIncome],
            ["Cash, year-end", (r) => r.cash],
          ] as [string, (r: YearResult) => number][]).map(([title, get]) => (
            <ScenarioLines key={title} title={title} get={get} min={5e4} max={1e8} ticks={[1e5, 1e6, 1e7]} cases={BOOTSTRAP_CASES} />
          ))}
        </div>
        <Source>Log scale: each gridline is ten times the one below. The four charts share one scale.</Source>
      </>
    ),
  },
  {
    id: "bootstrap-compare", chapter: "Bootstrap",
    render: () => (
      <>
        <Title wide>Bootstrap against the main plan: half the size in 2029, and still profitable every year.</Title>
        <table className={s.table}>
          <thead>
            <tr><th>2029</th>{BOOTSTRAP_CASES.flatMap((c) => [<th key={`${c.id}main`}>{c.name}, main plan</th>, <th key={`${c.id}boot`}>{c.name}, bootstrap</th>])}</tr>
          </thead>
          <tbody>
            {([
              ["ARR, year-end", (r) => money(r.arr)],
              ["Revenue", (r) => money(r.revenue)],
              ["Total costs, before research credit", (r) => money(r.cogs + r.fees + r.opex + r.cir)],
              ["Net income", (r) => money(r.netIncome)],
              ["Net margin", (r) => pct(r.netIncome / r.revenue)],
              ["Cash, year-end", (r) => money(r.cash)],
              ["Team, year-end", (r) => count(r.headcount)],
            ] as [string, (r: YearResult) => string][]).map(([label, get]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                {BOOTSTRAP_CASES.flatMap((c) => [
                  <td key={`${c.id}main`}>{get(RESULTS[c.id][2])}</td>,
                  <td key={`${c.id}boot`}><strong>{get(c.results[2])}</strong></td>,
                ])}
              </tr>
            ))}
          </tbody>
        </table>
        <Source>Half the ARR is an assumption, not a result: bootstrapping leaves less for marketing and a smaller team, so each case gets {pct(BOOTSTRAP.growth)} of the main plan&apos;s customers. Prices and gross margins on machines are the same.</Source>
      </>
    ),
  },
  {
    id: "bootstrap-pnl", chapter: "Bootstrap",
    render: () => (
      <>
        <Title wide>Bootstrap P&amp;L: profitable from the first year, because nobody is paid before the revenue is there.</Title>
        <Statement rows={PNL_ROWS} cases={BOOTSTRAP_CASES} />
      </>
    ),
  },
  {
    id: "bootstrap-costs", chapter: "Bootstrap",
    render: () => (
      <>
        <Title wide>Bootstrap costs: machines and AI credits first, salaries once ARR passes ${BOOTSTRAP.salaryArr / 1e3}k.</Title>
        <Statement rows={COST_ROWS} cases={BOOTSTRAP_CASES} />
        <Source>Same prices as the main plan. Neon and Cloudflare stay on their free tiers plus usage until salaries start. Tools then follow the main plan&apos;s rates per person, with none of its yearly growth.</Source>
      </>
    ),
  },
  {
    id: "bootstrap-taxes", chapter: "Bootstrap",
    render: () => (
      <>
        <Title wide>Bootstrap taxes: early profit is taxed from 2027, with little payroll to earn French credits.</Title>
        <Statement rows={TAX_ROWS} cases={BOOTSTRAP_CASES} />
        <Source>Same company structure, rates and credits as the main plan. Unpaid founders earn no JEI relief and no research credit, since both are counted on salaries.</Source>
      </>
    ),
  },
  {
    id: "bootstrap-balance", chapter: "Bootstrap",
    render: () => (
      <>
        <Title wide>Bootstrap balance sheet: ${count(BOOTSTRAP.openingCash)} of capital, no debt, and the rest is profit kept in the company.</Title>
        <Statement rows={BALANCE_ROWS} cases={BOOTSTRAP_CASES} />
        <Source>Year-end, with the same payment terms as the main plan. No dividends are paid.</Source>
      </>
    ),
  },
  {
    id: "bootstrap-cash", chapter: "Bootstrap",
    render: () => (
      <>
        <Title wide>Bootstrap cash flow: nothing raised, and customers fund every hire.</Title>
        <Statement rows={CASH_ROWS} cases={BOOTSTRAP_CASES} />
      </>
    ),
  },
  {
    id: "contact", chapter: "Contact",
    render: () => (
      <div className={s.cover}>
        <div className={s.coverText}>
          <h1 className={s.coverTitle}>Let&apos;s talk.</h1>
          <dl className={s.contact}>
            {[
              ["Founder", "Matthieu Duchatellier", null],
              ["Website", "matthieu.pm", "https://matthieu.pm"],
              ["X", "x.com/matthieu_pm", "https://x.com/matthieu_pm"],
              ["GitHub", "github.com/matthieu-pm", "https://github.com/matthieu-pm"],
              ["Carbon", "carbonhq.sh", "https://carbonhq.sh"],
              ["Source", REPO.replace("https://", ""), REPO],
            ].map(([label, value, href]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{href ? <a href={href} target="_blank" rel="noreferrer">{value}</a> : value}</dd>
              </div>
            ))}
          </dl>
        </div>
        <Molecule size={480} presence="idle" />
      </div>
    ),
  },
];
