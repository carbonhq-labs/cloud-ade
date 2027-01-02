import type { ReactNode } from "react";
import { ClaudeGlyph } from "@/components/ClaudeGlyph";
import { GrokGlyph } from "@/components/GrokGlyph";
import { OpenAIGlyph } from "@/components/OpenAIGlyph";
import { OrbMark } from "@/components/Wordmark";
import { REPO } from "@/lib/links";
import { BrainGlyph } from "./BrainGlyph";
import { BrainWindow } from "./BrainWindow";
import { CanvasWindow } from "./CanvasWindow";
import { useCopy, type Copy, type Text } from "./copy";
import { Molecule } from "./Molecule";
import { Stack } from "./Stack";
import { CloudWindow, WorkspaceWindow } from "./Windows";
import {
  ASSUMPTIONS, BOOTSTRAP, BOOTSTRAP_CASES, BOOTSTRAP_RUNWAY, CAP_TABLE, ENTERPRISE, INFRA_PER_USER, PLANS, RESULTS, SCENARIOS, YEARS, enterpriseShare, lifetimeValue, marginRange,
  type BootstrapCase, type BootstrapMonth, type ScenarioId, type YearResult,
} from "./model";
import s from "./slides.module.css";

type ChapterId = "cover" | "purpose" | "problem" | "solution" | "whyNow" | "market" | "competition" | "product" | "model" | "team" | "funding" | "financials" | "bootstrap" | "contact";

/// Each chapter's name, in English and French.
export const CHAPTERS: Record<ChapterId, Text> = {
  cover: ["Carbon", "Carbon"],
  purpose: ["Purpose", "Mission"],
  problem: ["Problem", "Problème"],
  solution: ["Solution", "Solution"],
  whyNow: ["Why now", "Contexte"],
  market: ["Market", "Marché"],
  competition: ["Competition", "Concurrence"],
  product: ["Product", "Produit"],
  model: ["Business model", "Modèle"],
  team: ["Team", "Équipe"],
  funding: ["Funding", "Financement"],
  financials: ["Financials", "Finances"],
  bootstrap: ["Bootstrap", "Bootstrap"],
  contact: ["Contact", "Contact"],
};

/// A slide holds both languages side by side, so its layout and figures are written once.
export type Slide = { id: string; chapter: ChapterId; render: (copy: Copy) => ReactNode };

const REPORT: Text = ["Carbon ADE market research, December 2026", "l’étude de marché ADE de Carbon, décembre 2026"];

function Title({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <h2 className={s.title} data-wide={wide || undefined}>{children}</h2>;
}

function Lead({ children }: { children: ReactNode }) {
  return <p className={s.lead}>{children}</p>;
}

function Source({ children }: { children: ReactNode }) {
  return <p className={s.source}>{children}</p>;
}

type TagKind = "proposal" | "placeholder" | "assumption" | "development";

const TAGS: Record<TagKind, Text> = {
  proposal: ["Proposal", "Proposition"],
  placeholder: ["Placeholder", "À compléter"],
  assumption: ["Assumption", "Hypothèse"],
  development: ["In development", "En développement"],
};

function Tag({ kind = "proposal" }: { kind?: TagKind }) {
  const { t } = useCopy();
  return <span className={s.tag} data-kind={kind}>{t(...TAGS[kind])}</span>;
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
  const { t } = useCopy();
  const pitch = 17.6;
  const radius = 5.2;
  const rows = Math.ceil(high / columns);
  return (
    <div className={s.week} data-carbon={carbon || undefined}>
      <p className={s.cardTitle}>{name}</p>
      <p className={s.weekCount}>{low}–{high}</p>
      <p className={s.weekUnit}>{t("merged pull requests a week", "pull requests fusionnées par semaine")}</p>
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
  const { t } = useCopy();
  if (v === "y") return <span className={s.dot} aria-label={t("Yes", "Oui")} />;
  if (v === "p") return <span className={s.half} aria-label={t("Partial", "En partie")} />;
  if (v === "n") return <span className={s.dash} aria-label={t("No", "Non")}>—</span>;
  return <span className={s.cellText}>{v}</span>;
}

/// One case's three years, from the main plan or the bootstrap branch.
type Case = { id: ScenarioId; name: Text; results: readonly YearResult[] };
type Row = { label: Text; get: (r: YearResult, copy: Copy) => string; strong?: boolean; sub?: boolean };

const MAIN_CASES: readonly Case[] = SCENARIOS.map((sc) => ({ id: sc.id, name: sc.name, results: RESULTS[sc.id] }));

/// The three statements share one layout: a row per line, a column per year,
/// the cases side by side.
function Statement({ rows, cases = MAIN_CASES }: { rows: Row[]; cases?: readonly Case[] }) {
  const copy = useCopy();
  const { t } = copy;
  return (
    <table className={s.stmt} data-dense={rows.length > 14 || undefined}>
      <thead>
        <tr>
          <th />
          {cases.map((sc) => (
            <th key={sc.id} colSpan={YEARS.length} className={s.scenarioHead} data-goal={sc.id === "goal" || undefined}>{t(...sc.name)}</th>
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
          <tr key={row.label[0]} data-strong={row.strong || undefined} data-sub={row.sub || undefined}>
            <th scope="row">{t(...row.label)}</th>
            {cases.flatMap((sc) => sc.results.map((r, i) => (
              <td key={`${sc.id}${r.year}`} data-first={i === 0 || undefined} data-goal={sc.id === "goal" || undefined}>
                {row.get(r, copy)}
              </td>
            )))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/// A bar is narrower than "14,9 M$", and the axis already says dollars, so the French label ends at the M.
const barLabel = (amount: string) => amount.replace(/[.,]0(?=\s?M)/, "").replace(/M\$$/, "M");

/// Year-end ARR per scenario on a log scale, so the low case stays readable
/// beside the high case's $230M.
function ArrChart() {
  const { t, money, short } = useCopy();
  const W = 720, H = 400, left = 64, bottom = 34, top = 16;
  const min = Math.log10(5e5), max = Math.log10(3e8);
  const y = (v: number) => top + (H - top - bottom) * (1 - (Math.log10(v) - min) / (max - min));
  const group = (W - left) / 3;
  const bar = 34;
  const ticks = [1e6, 1e7, 1e8];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={s.chart} role="img" aria-label={t("Year-end ARR by scenario, log scale", "ARR en fin d’année par scénario, échelle logarithmique")}>
      {ticks.map((tick) => (
        <g key={tick}>
          <line x1={left} x2={W} y1={y(tick)} y2={y(tick)} className={s.grid} />
          <text x={left - 10} y={y(tick) + 5} textAnchor="end" className={s.axis}>{short(tick)}</text>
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
                <text x={x + bar / 2} y={y(v) - 7} textAnchor="middle" className={s.barLabel}>{barLabel(money(v))}</text>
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
  const { t, money, short } = useCopy();
  const W = 690, H = 232, left = 58, right = 150, top = 12, bottom = 30;
  const lo = Math.log10(min), hi = Math.log10(max);
  const x = (i: number) => left + 24 + ((W - left - right - 36) * i) / (YEARS.length - 1);
  // Rounded: the last digits of a log differ between the server and the browser, which breaks hydration.
  const y = (v: number) => Math.round((top + (H - top - bottom) * (1 - (Math.log10(v) - lo) / (hi - lo))) * 10) / 10;
  const lines = cases.map((sc) => ({ id: sc.id, name: t(...sc.name), values: sc.results.map(get) }));
  // Two cases can end within a few pixels of each other, so each label keeps a line's height from the one below.
  const labels = lines.map((line) => ({ id: line.id, y: y(line.values[2]) })).sort((a, b) => b.y - a.y);
  labels.forEach((label, i) => { if (i) label.y = Math.min(label.y, labels[i - 1].y - 19); });
  return (
    <div>
      <p className={s.cardTitle}>{title}</p>
      <svg viewBox={`0 0 ${W} ${H}`} className={s.chart} role="img" aria-label={t(`${title} by scenario, 2027 to 2029, log scale`, `${title} par scénario, de 2027 à 2029, échelle logarithmique`)}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={left} x2={W - right} y1={y(tick)} y2={y(tick)} className={s.grid} />
            <text x={left - 10} y={y(tick) + 5} textAnchor="end" className={s.axis}>{short(tick)}</text>
          </g>
        ))}
        {YEARS.map((year, i) => <text key={year} x={x(i)} y={H - 6} textAnchor="middle" className={s.axis}>{year}</text>)}
        {lines.map((line) => (
          <g key={line.id} className={s.line} data-scenario={line.id}>
            <polyline points={line.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
            {line.values.map((v, i) => (
              <circle key={YEARS[i]} cx={x(i)} cy={y(v)} r={4.5}><title>{`${line.name}, ${YEARS[i]}${t(": ", " : ")}${money(v)}`}</title></circle>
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
  const { t } = useCopy();
  return (
    <div className={s.legend}>
      {SCENARIOS.map((sc) => <span key={sc.id}><i data-scenario={sc.id} />{t(...sc.name)}</span>)}
    </div>
  );
}

/// Month-end cash through the first year, when $2,500 is all there is.
function BootstrapCash() {
  const { t, months, money, short, usd } = useCopy();
  const W = 690, H = 345, left = 58, right = 130, top = 12, bottom = 30;
  const lo = Math.log10(1e3), hi = Math.log10(2e6);
  const x = (i: number) => Math.round((left + 14 + ((W - left - right - 26) * i) / 11) * 10) / 10;
  const y = (v: number) => Math.round((top + (H - top - bottom) * (1 - (Math.log10(v) - lo) / (hi - lo))) * 10) / 10;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={s.chart} role="img" aria-label={t("Month-end cash in 2027 by case, log scale", "Trésorerie en fin de mois en 2027 par scénario, échelle logarithmique")}>
      {[1e3, 1e4, 1e5, 1e6].map((tick) => (
        <g key={tick}>
          <line x1={left} x2={W - right} y1={y(tick)} y2={y(tick)} className={s.grid} />
          <text x={left - 10} y={y(tick) + 5} textAnchor="end" className={s.axis}>{short(tick)}</text>
        </g>
      ))}
      {months.map((m, i) => <text key={m} x={x(i)} y={H - 6} textAnchor="middle" className={s.axis}>{m}</text>)}
      {BOOTSTRAP_CASES.map((c) => {
        const cash = c.months.slice(0, 12).map((m) => m.cash);
        return (
          <g key={c.id} className={s.line} data-scenario={c.id}>
            <polyline points={cash.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
            {cash.map((v, i) => (
              <circle key={months[i]} cx={x(i)} cy={y(v)} r={4}><title>{`${t(...c.name)}, ${months[i]} 2027${t(": ", " : ")}${usd(v)}`}</title></circle>
            ))}
            <text x={x(11) + 14} y={y(cash[11]) + 5} className={s.lineLabel}>{t(...c.name)} <tspan>{money(cash[11])}</tspan></text>
          </g>
        );
      })}
    </svg>
  );
}

const PNL_ROWS: Row[] = [
  { label: ["Revenue", "Chiffre d’affaires"], get: (r, { money }) => money(r.revenue), strong: true },
  { label: ["of which enterprise", "dont entreprises"], get: (r, { money }) => money(r.entRevenue), sub: true },
  { label: ["VM provider, AI credits, Brain, Neon, Cloudflare", "Fournisseur de VM, crédits IA, Brain, Neon, Cloudflare"], get: (r, { money }) => money(-r.cogs) },
  { label: ["Payment fees", "Frais de paiement"], get: (r, { money }) => money(-r.fees) },
  { label: ["Gross profit", "Marge brute"], get: (r, { money }) => money(r.grossProfit), strong: true },
  { label: ["Gross margin", "Taux de marge brute"], get: (r, { pct }) => pct(r.grossMargin), sub: true },
  { label: ["R&D, net of research credit", "R&D, nette du crédit d’impôt"], get: (r, { money }) => money(-r.rnd) },
  { label: ["Sales and marketing", "Ventes et marketing"], get: (r, { money }) => money(-r.sm) },
  { label: ["General and admin", "Frais généraux"], get: (r, { money }) => money(-r.ga) },
  { label: ["EBITDA", "EBITDA"], get: (r, { money }) => money(r.ebitda), strong: true },
  { label: ["Corporate tax, France and US", "Impôt sur les sociétés, France et É.-U."], get: (r, { money }) => money(-r.tax) },
  { label: ["Net income", "Résultat net"], get: (r, { money }) => money(r.netIncome), strong: true },
  { label: ["Tools and infra, included above", "Outils et infra, inclus ci-dessus"], get: (r, { money }) => money(-(r.aiPlans + r.workspace + r.otherSoftware + r.ramp + r.neon + r.cloudflare)), sub: true },
  { label: ["Headcount, year-end", "Effectif en fin d’année"], get: (r, { count }) => count(r.headcount), sub: true },
];

const COST_ROWS: Row[] = [
  { label: ["VM provider", "Fournisseur de VM"], get: (r, { money }) => money(r.machines) },
  { label: ["AI credits", "Crédits IA"], get: (r, { money }) => money(r.credits) },
  { label: ["Carbon Brain", "Carbon Brain"], get: (r, { money }) => money(r.brain) },
  { label: ["Neon database", "Base de données Neon"], get: (r, { money }) => money(r.neon) },
  { label: ["Cloudflare", "Cloudflare"], get: (r, { money }) => money(r.cloudflare) },
  { label: ["Payment fees", "Frais de paiement"], get: (r, { money }) => money(r.fees) },
  { label: ["Salaries", "Salaires"], get: (r, { money }) => money(r.salaries) },
  { label: ["Employer charges, after JEI", "Charges patronales, après JEI"], get: (r, { money }) => money(r.employerCharges - r.jei) },
  { label: ["AI plans for the team", "Abonnements IA de l’équipe"], get: (r, { money }) => money(r.aiPlans) },
  { label: ["Google Workspace", "Google Workspace"], get: (r, { money }) => money(r.workspace) },
  { label: ["Other software", "Autres logiciels"], get: (r, { money }) => money(r.otherSoftware) },
  { label: ["Ramp", "Ramp"], get: (r, { money }) => money(r.ramp) },
  { label: ["Marketing", "Marketing"], get: (r, { money }) => money(r.marketing) },
  { label: ["Office and admin", "Bureaux et administration"], get: (r, { money }) => money(r.office + r.delaware) },
  { label: ["Total, before research credit", "Total, avant crédit d’impôt recherche"], get: (r, { money }) => money(r.cogs + r.fees + r.opex + r.cir), strong: true },
];

const TAX_ROWS: Row[] = [
  { label: ["Employer charges, France", "Charges patronales, France"], get: (r, { money }) => money(r.employerCharges) },
  { label: ["JEI relief on R&D staff", "Exonération JEI sur l’équipe R&D"], get: (r, { money }) => money(-r.jei) },
  { label: ["Research tax credit (CIR)", "Crédit d’impôt recherche (CIR)"], get: (r, { money }) => money(-r.cir) },
  { label: ["French corporate tax", "Impôt sur les sociétés, France"], get: (r, { money }) => money(r.frenchTax) },
  { label: ["US federal tax", "Impôt fédéral américain"], get: (r, { money }) => money(r.federalTax) },
  { label: ["US state tax", "Impôt des États américains"], get: (r, { money }) => money(r.stateTax) },
  { label: ["Delaware franchise tax", "Franchise tax du Delaware"], get: (r, { money }) => money(r.delaware) },
  { label: ["Taxes, net", "Impôts et charges, nets"], get: (r, { money }) => money(r.employerCharges - r.jei - r.cir + r.frenchTax + r.federalTax + r.stateTax + r.delaware), strong: true },
  { label: ["VAT and sales tax collected", "TVA et sales tax collectées"], get: (r, { money }) => money(r.vatCollected), sub: true },
  { label: ["Owed at year-end", "À reverser en fin d’année"], get: (r, { money }) => money(r.vatOwed), sub: true },
];

const BALANCE_ROWS: Row[] = [
  { label: ["Cash", "Trésorerie"], get: (r, { money }) => money(r.cash) },
  { label: ["Receivables", "Créances clients"], get: (r, { money }) => money(r.receivables) },
  { label: ["Research tax credit due", "Crédit d’impôt recherche à recevoir"], get: (r, { money }) => money(r.cirDue) },
  { label: ["Total assets", "Total de l’actif"], get: (r, { money }) => money(r.totalAssets), strong: true },
  { label: ["Payables", "Dettes fournisseurs"], get: (r, { money }) => money(r.payables) },
  { label: ["Deferred revenue", "Produits constatés d’avance"], get: (r, { money }) => money(r.deferred) },
  { label: ["VAT and sales tax owed", "TVA et sales tax à reverser"], get: (r, { money }) => money(r.vatOwed) },
  { label: ["Total liabilities", "Total des dettes"], get: (r, { money }) => money(r.totalLiabilities), strong: true },
  { label: ["Paid-in capital", "Capital apporté"], get: (r, { money }) => money(r.paidIn) },
  { label: ["Retained earnings", "Résultats mis en réserve"], get: (r, { money }) => money(r.retained) },
  { label: ["Total equity", "Total des capitaux propres"], get: (r, { money }) => money(r.totalEquity), strong: true },
  { label: ["Liabilities and equity", "Total du passif"], get: (r, { money }) => money(r.totalLiabilities + r.totalEquity), sub: true },
];

const CASH_ROWS: Row[] = [
  { label: ["Net income", "Résultat net"], get: (r, { money }) => money(r.netIncome) },
  { label: ["Change in working capital", "Variation du BFR"], get: (r, { money }) => money(r.dWorkingCapital) },
  { label: ["Cash from operations", "Flux d’exploitation"], get: (r, { money }) => money(r.cfo), strong: true },
  { label: ["Cash from investing", "Flux d’investissement"], get: (_, { money }) => money(0), sub: true },
  { label: ["Cash from financing", "Flux de financement"], get: (r, { money }) => money(r.cff) },
  { label: ["Net change in cash", "Variation nette de trésorerie"], get: (r, { money }) => money(r.netCash), strong: true },
  { label: ["Cash, year-end", "Trésorerie en fin d’année"], get: (r, { money }) => money(r.cash), strong: true },
];

const bootLow = BOOTSTRAP_CASES[0];
const bootHigh = BOOTSTRAP_CASES[2];
const bootLowestCash = Math.min(...BOOTSTRAP_CASES.flatMap((c) => c.months.map((m) => m.cash)));
/// "Feb 2028" for the first month of a case that passes the test.
function firstMonth({ t, months }: Copy, c: BootstrapCase, test: (m: BootstrapMonth) => boolean) {
  const i = c.months.findIndex(test);
  return i < 0 ? t("After 2029", "Après 2029") : `${months[i % 12]} ${YEARS[Math.floor(i / 12)]}`;
}

/// Months the opening cash and the raise would cover a year's spending on team, tools, marketing and office.
function monthsFunded(r: YearResult) {
  return (ASSUMPTIONS.openingCash + ASSUMPTIONS.financing) / ((r.opex + r.cir) / 12);
}
/// "3 to 10" across a set of cases.
function range({ t }: Copy, cases: readonly Case[], get: (c: readonly YearResult[]) => number, format: (n: number) => string) {
  const values = cases.map((c) => get(c.results));
  return `${format(Math.min(...values))} ${t("to", "à")} ${format(Math.max(...values))}`;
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
/// "61–63%", low end first.
const marginText = ({ pct }: Copy, offer: Parameters<typeof marginRange>[0]) => {
  const [high, low] = marginRange(offer);
  return `${Math.round(low * 100)}–${pct(high)}`;
};
/// The research's serviceable market in 2029.
const SAM_2029 = 3.1e9;

export const SLIDES: Slide[] = [
  {
    id: "cover", chapter: "cover",
    render: ({ t }) => (
      <div className={s.cover}>
        <div className={s.coverText}>
          <p className={s.kicker}>{t("Business plan · December 2026", "Business plan · décembre 2026")}</p>
          <h1 className={s.coverTitle}>{t("Build what's next", "Construisez le futur")}</h1>
          <p className={s.coverMeta}>{t("Matthieu Duchatellier and Lucas Huang, founders · carbonhq.sh", "Matthieu Duchatellier et Lucas Huang, fondateurs · carbonhq.sh")}</p>
        </div>
        <Molecule size={560} />
      </div>
    ),
  },
  {
    id: "purpose", chapter: "purpose",
    render: ({ t }) => (
      <>
        <div className={s.statement}>
          <p className={s.statementText} data-size="hero">
            {t("Carbon puts intelligence in everyone's hands, so anyone can build what they imagine.", "Carbon met l’intelligence entre toutes les mains, pour que chacun puisse créer ce qu’il imagine.")}
          </p>
        </div>
      </>
    ),
  },
  {
    id: "workspace", chapter: "purpose",
    render: ({ t }) => (
      <Step no="01" when={t("The product core", "Le cœur du produit")} title={t("A free workspace", "Un espace de travail gratuit")} visual={<WorkspaceWindow />}>
        {t("Write code, design on a canvas and make documents and videos beside Claude Code, Codex, pi, Grok, Antigravity, fx, Mistral or any ACP agent.", "Écrivez du code, dessinez sur un canevas, créez des documents et des vidéos à côté de Claude Code, Codex, pi, Grok, Antigravity, fx, Mistral ou tout agent ACP.")}
      </Step>
    ),
  },
  {
    id: "cloud", chapter: "purpose",
    render: ({ t, usd }) => (
      <Step no="02" when={t("The business today · 2027", "L’activité aujourd’hui · 2027")} title={t("Cloud plans for the agents", "Des forfaits cloud pour les agents")} tone="wash" visual={<CloudWindow />}>
        {t(<>The app stays free. Cloud plans sell machine minutes and AI credits from {usd(PLANS[0].price)} a month, and enterprise plans follow in mid 2027. Carbon Brain, now in development, will join every plan.</>,
        <>L’app reste gratuite. Les forfaits cloud vendent des minutes machine et des crédits IA à partir de {usd(PLANS[0].price)} par mois, et les forfaits entreprise suivent mi-2027. Carbon Brain, en cours de développement, rejoindra tous les forfaits.</>)}
      </Step>
    ),
  },
  {
    id: "stack", chapter: "purpose",
    render: ({ t }) => (
      <Step no="03" when={t("The business next · 2028+", "L’activité ensuite · 2028+")} title={t("Own infrastructure, gateway and models", "Infrastructure, passerelle et modèles maison")} tone="ink" visual={<Stack />}>
        {t("Carbon's own machines under the cloud plans, an AI gateway that makes credits cheaper, then Carbon's own coding and design models.", "Les machines de Carbon sous les forfaits cloud, une passerelle IA qui rend les crédits moins chers, puis des modèles de code et de design signés Carbon.")}
      </Step>
    ),
  },
  {
    id: "problem", chapter: "problem",
    render: ({ t }) => (
      <>
        <Title>{t("Agents write the code now. Running them has become the job, and it is a mess.", "Les agents écrivent désormais le code. Les piloter est devenu le métier, et c’est le désordre.")}</Title>
        <div className={s.grid4}>
          <div className={s.card}><p className={s.big}>{t("61%", "61 %")}</p><p className={s.cardTitle}>{t("Many agents, many windows", "Trop d’agents, trop de fenêtres")}</p><p>{t("of developers mix models, and 30% run two or more agents at once, each in its own terminal, app and subscription.", "des développeurs combinent plusieurs modèles, et 30 % font tourner au moins deux agents à la fois, chacun avec son terminal, son app et son abonnement.")}</p></div>
          <div className={s.card}><p className={s.big}>{t("40%+", "40 %+")}</p><p className={s.cardTitle}>{t("Review is the bottleneck", "La relecture bloque tout")}</p><p>{t("of GitHub pull requests are now started by an agent. “Validation is the bottleneck,” users say, not generation.", "des pull requests GitHub sont maintenant ouvertes par un agent. « Le goulot, c’est la validation », disent les utilisateurs, pas la génération.")}</p></div>
          <div className={s.card}><p className={s.big}>{t("$2–5k", "2–5 k$")}</p><p className={s.cardTitle}>{t("Costs run away", "Les coûts s’envolent")}</p><p>{t("a month per developer is where Gartner sees AI coding bills heading, and agent vendors still ship no real cost controls.", "par mois et par développeur : c’est là que Gartner voit aller les factures de code par IA, et les éditeurs d’agents n’offrent toujours aucun vrai contrôle des coûts.")}</p></div>
          <div className={s.card}><p className={s.big}>{t("23%", "23 %")}</p><p className={s.cardTitle}>{t("Work spills past code", "Le travail déborde du code")}</p><p>{t("of Claude Code sessions are documents and analysis. Designs, docs and video live in other tools, far from the agents.", "des sessions Claude Code sont des documents et des analyses. Design, docs et vidéo vivent dans d’autres outils, loin des agents.")}</p></div>
        </div>
        <Source>{t(<>Sources: GitHub Octoverse 2026; Stack Overflow 2026; Hacker News; Gartner, June 2026; Anthropic Economic Index, Dec 2026. Via {t(...REPORT)}.</>,
          <>Sources : GitHub Octoverse 2026 ; Stack Overflow 2026 ; Hacker News ; Gartner, juin 2026 ; Anthropic Economic Index, déc. 2026. Via {t(...REPORT)}.</>)}</Source>
      </>
    ),
  },
  {
    id: "today", chapter: "problem",
    render: (copy) => {
      const { t } = copy;
      return (
      <>
        <Title>{t("How they cope today: five workarounds, each with a cost.", "Comment ils s’en sortent aujourd’hui : cinq solutions de fortune, chacune avec un coût.")}</Title>
        <table className={s.table}>
          <thead><tr><th>{t("Today's workaround", "Solution de fortune")}</th><th>{t("Who", "Qui")}</th><th>{t("What it costs them", "Ce qu’elle leur coûte")}</th></tr></thead>
          <tbody>
            <tr><td>{t("Terminal tabs, one agent CLI in each, worktrees by hand", "Des onglets de terminal, un agent dans chacun, des worktrees à la main")}</td><td>{t("Most multi-agent developers", "La plupart des développeurs multi-agents")}</td><td>{t("No shared view of what each agent did; diffs, ports and branches tracked by memory", "Aucune vue commune de ce qu’a fait chaque agent ; diffs, ports et branches suivis de mémoire")}</td></tr>
            <tr><td>{t("The lab's own app: Claude Code desktop, the Codex app", "L’app du labo : Claude Code desktop, l’app Codex")}</td><td>{t("Single-vendor users", "Utilisateurs d’un seul éditeur")}</td><td>{t("One vendor's agent only, while 61% of developers mix models", "L’agent d’un seul éditeur, alors que 61 % des développeurs combinent les modèles")}</td></tr>
            <tr><td>{t("A code-only ADE: T3 Code, Orca, Emdash, Conductor", "Un ADE limité au code : T3 Code, Orca, Emdash, Conductor")}</td><td>{t("Early adopters", "Early adopters")}</td><td>{t("Design and docs stay elsewhere. Conductor was bought by Meta, announced its shutdown, then reversed it on 13 Nov 2026", "Design et docs restent ailleurs. Conductor a été racheté par Meta, a annoncé sa fermeture, puis est revenu sur sa décision le 13 nov. 2026")}</td></tr>
            <tr><td>{t("Cloud agents: Capy, Codex cloud, Grok Build", "Des agents cloud : Capy, Codex cloud, Grok Build")}</td><td>{t("Teams that can pay", "Équipes qui peuvent payer")}</td><td>{t("Code leaves the machine, models are billed at API price, and work is locked to one cloud", "Le code quitte la machine, les modèles sont facturés au prix API et le travail est enfermé dans un seul cloud")}</td></tr>
            <tr><td>{t("Figma, then screenshots pasted into an agent", "Figma, puis des captures collées dans un agent")}</td><td>{t("Designers who code", "Designers qui codent")}</td><td>{t("Handoff by copy and paste; the design and the running code drift apart", "Transmission par copier-coller ; le design et le code en production s’éloignent")}</td></tr>
          </tbody>
        </table>
        <Source>{t(<>Sources: feature matrix in {t(...REPORT)}; SiliconANGLE, 4 Nov 2026; Conductor changelog 0.94.2, 13 Nov 2026.</>,
          <>Sources : matrice des fonctionnalités dans {t(...REPORT)} ; SiliconANGLE, 4 nov. 2026 ; journal des versions de Conductor 0.94.2, 13 nov. 2026.</>)}</Source>
      </>
      );
    },
  },
  {
    id: "value", chapter: "solution",
    render: ({ t }) => (
      <>
        <Title>{t("One workspace for every agent and every kind of work.", "Un seul espace pour tous les agents et tous les types de travail.")}</Title>
        <div className={s.grid3}>
          <div className={s.card}><p className={s.cardKicker}>{t("Any agent", "Tous les agents")}</p><p className={s.cardTitle}>{t("Bring your own agents and subscriptions", "Apportez vos agents et vos abonnements")}</p><p>{t("Claude Code, Codex, pi, Grok, fx and any ACP agent side by side. Carbon runs the official, unmodified CLIs on the plans users already pay for.", "Claude Code, Codex, pi, Grok, fx et tout agent ACP côte à côte. Carbon lance les CLI officielles, non modifiées, sur les forfaits que les utilisateurs paient déjà.")}</p></div>
          <div className={s.card}><p className={s.cardKicker}>{t("Beyond code", "Au-delà du code")}</p><p className={s.cardTitle}>{t("Design, documents and video beside the code", "Design, documents et vidéo à côté du code")}</p><p>{t("A design canvas with Figma import and React layers, Pages and slides, video, a browser per session, issues and pull requests.", "Un canevas de design avec import Figma et calques React, Pages et diapositives, vidéo, un navigateur par session, issues et pull requests.")}</p></div>
          <div className={s.card}><p className={s.cardKicker}>{t("Always on", "Toujours actif")}</p><p className={s.cardTitle}>{t("Work that keeps going", "Un travail qui continue")}</p><p>{t("A background server keeps sessions running after the app quits. Atoms hold a role, a memory and routines; Board lets people and agents hand off work.", "Un serveur en arrière-plan garde les sessions actives après la fermeture de l’app. Les Atoms ont un rôle, une mémoire et des routines ; Board permet aux personnes et aux agents de se passer le relais.")}</p></div>
        </div>
        <div className={s.beforeAfter}>
          <p><span>{t("Before", "Avant")}</span>{t("Six terminals, three apps, a canvas in another window and a bill from each.", "Six terminaux, trois apps, un canevas dans une autre fenêtre et une facture pour chacun.")}</p>
          <p><span>{t("With Carbon", "Avec Carbon")}</span>{t("One window that runs them all, shows what changed, and keeps running on a Mac, a Linux server or Carbon's cloud.", "Une fenêtre qui les pilote tous, montre ce qui a changé et continue de tourner sur un Mac, un serveur Linux ou le cloud de Carbon.")}</p>
        </div>
      </>
    ),
  },
  {
    id: "canvas", chapter: "solution",
    render: ({ t }) => (
      <>
        <Title wide>{t("The canvas: a real design tool beside the agents and the code.", "Le canevas : un vrai outil de design à côté des agents et du code.")}</Title>
        <CanvasWindow />
        <Source>{t("The canvas editor that ships in Carbon today, open on a sample design. Layers are real web elements, agents edit the same file, and designs export as code.", "L’éditeur de canevas livré dans Carbon aujourd’hui, ouvert sur un exemple de design. Les calques sont de vrais éléments web, les agents modifient le même fichier et les designs s’exportent en code.")}</Source>
      </>
    ),
  },
  {
    id: "brain", chapter: "solution",
    render: ({ t }) => (
      <Step no={<BrainGlyph name="brain" className="size-28" />} when={<Tag kind="development" />} title={t("Carbon Brain: one memory for the team", "Carbon Brain : une mémoire pour toute l’équipe")} visual={<BrainWindow />}>
        {t("It syncs the company's documents, writes down short facts that each name their source, and answers every agent from them. Slack and similar apps are read live. Every cloud plan will include it.", "Il synchronise les documents de l’entreprise, en tire des faits courts qui citent leur source et s’en sert pour répondre à chaque agent. Slack et les apps similaires sont lus en direct. Tous les forfaits cloud l’incluront.")}
      </Step>
    ),
  },
  {
    id: "example", chapter: "solution",
    render: ({ t }) => (
      <>
        <Title>{t("What Carbon changed for Matthieu: at least five times as many pull requests merged.", "Avec Carbon, Matthieu fusionne au moins cinq fois plus de pull requests.")}</Title>
        <div className={s.weeks}>
          <Week name={t("Before Carbon", "Avant Carbon")} low={70} high={80} columns={20} />
          <Week name={t("With Carbon", "Avec Carbon")} low={400} high={600} columns={50} carbon />
        </div>
        <Source>{t("One dot is one pull request; faint dots are the top of the range, which depends on their size. Founder's own count. Daily work moved to Carbon around 30 November 2026.", "Un point représente une pull request ; les points clairs sont le haut de la fourchette, qui dépend de leur taille. Décompte personnel du fondateur. Le travail quotidien est passé sur Carbon vers le 30 novembre 2026.")}</Source>
      </>
    ),
  },
  {
    id: "where", chapter: "solution",
    render: ({ t }) => (
      <>
        <Title>{t("Where Carbon sits: between the people and the agents, above the models.", "La place de Carbon : entre les personnes et les agents, au-dessus des modèles.")}</Title>
        <div className={s.stack}>
          <div className={s.layer}><span>{t("People", "Personnes")}</span><p>{t("Developers, designers and their teams", "Développeurs, designers et leurs équipes")}</p><em>Board · issues · pull requests</em></div>
          <div className={s.layer} data-carbon><span>{t("Carbon app", "App Carbon")}</span><p>{t("Chat, crew, changes, canvas, Pages, video, browser", "Chat, crew, modifications, canevas, Pages, vidéo, navigateur")}</p><em>{t("macOS · Windows and Linux in beta · iOS", "macOS · Windows et Linux en bêta · iOS")}</em></div>
          <div className={s.layer} data-carbon><span>{t("Carbon server", "Serveur Carbon")}</span><p>{t(<>Sessions, worktrees, Atoms, automations, the <code>carbon</code> CLI</>,
            <>Sessions, worktrees, Atoms, automatisations, la CLI <code>carbon</code></>)}</p><em>{t("Your Mac · a Linux box · Carbon Cloud", "Votre Mac · un serveur Linux · Carbon Cloud")}</em></div>
          <div className={s.layer} data-next><span>{t("Agent CLIs", "CLI d’agents")}</span><p>{t("Claude Code, Codex, pi, Grok Build, fx, any ACP agent", "Claude Code, Codex, pi, Grok Build, fx, tout agent ACP")}</p><em>{t("Official, unmodified binaries today · Carbon's own next", "Binaires officiels non modifiés aujourd’hui · celle de Carbon ensuite")}</em></div>
          <div className={s.layer} data-next><span>Infrastructure</span><p>{t("The machines cloud sessions run on, then the GPUs that serve models", "Les machines des sessions cloud, puis les GPU qui servent les modèles")}</p><em>{t("A VM provider today · Carbon's own next", "Un fournisseur de VM aujourd’hui · les machines de Carbon ensuite")}</em></div>
          <div className={s.layer} data-next><span>{t("Models", "Modèles")}</span><p>{t("Anthropic, OpenAI, xAI, Google, Mistral, open weights", "Anthropic, OpenAI, xAI, Google, Mistral, modèles ouverts")}</p><em>{t("Users' own plans today · Carbon gateway and models next", "Forfaits des utilisateurs aujourd’hui · passerelle et modèles Carbon ensuite")}</em></div>
        </div>
        <Source>{t("Carbon owns the two blue layers today. The dashed layers are where the business goes next.", "Carbon possède aujourd’hui les deux couches bleues. Les couches en pointillés sont la suite de l’activité.")}</Source>
      </>
    ),
  },
  {
    id: "use-cases", chapter: "solution",
    render: ({ t }) => (
      <>
        <Title>{t("Use cases.", "Cas d’usage.")}</Title>
        <div className={s.grid3}>
          {[
            [t("Fan out a sprint", "Répartir un sprint"), t("Four Linear issues become four sessions, each on its own branch and worktree, each ending in a pull request.", "Quatre issues Linear deviennent quatre sessions, chacune sur sa branche et son worktree, chacune conclue par une pull request.")],
            [t("Review across labs", "Relire entre labos"), t("A Codex session reviews what Claude Code wrote, from its own checkout, and sends findings back.", "Une session Codex relit ce que Claude Code a écrit, depuis sa propre copie du code, et renvoie ses remarques.")],
            [t("Design to code", "Du design au code"), t("Drag over a frame on the canvas, ask for a change, and watch the agent edit the layer, then export the code.", "Sélectionnez un cadre sur le canevas, demandez un changement, regardez l’agent modifier le calque, puis exportez le code.")],
            [t("An always-on teammate", "Un équipier toujours actif"), t("An Atom watches the nightly build, posts to Board, and hands a fix to a new session when it fails.", "Un Atom surveille le build de nuit, publie sur Board et confie la correction à une nouvelle session en cas d’échec.")],
            [t("Work with the laptop closed", "Travailler ordinateur fermé"), t("A Carbon Cloud machine keeps the dev server and agents running; the iPhone app checks in on them.", "Une machine Carbon Cloud garde le serveur de dev et les agents actifs ; l’app iPhone permet de les suivre.")],
            [t("Docs and launch films", "Docs et films de lancement"), t("Specs, slides and product videos made beside the code, by the same agents, linked to the same project.", "Specs, diapositives et vidéos produit créées à côté du code, par les mêmes agents, liées au même projet.")],
          ].map(([title, body], i) => (
            <div key={title} className={s.useCase}><span>{String(i + 1).padStart(2, "0")}</span><p className={s.cardTitle}>{title}</p><p>{body}</p></div>
          ))}
        </div>
      </>
    ),
  },
  {
    id: "history", chapter: "whyNow",
    render: ({ t }) => (
      <>
        <Title>{t("Each wave of AI coding moved the work up a level. The next one is the workspace.", "Chaque vague de code par IA a élevé le travail d’un cran. La prochaine, c’est l’espace de travail.")}</Title>
        <ol className={s.timeline}>
          <li><span>2021</span><p className={s.cardTitle}>{t("Autocomplete", "Autocomplétion")}</p><p>{t("GitHub Copilot puts AI inside the editor, one line at a time.", "GitHub Copilot place l’IA dans l’éditeur, une ligne à la fois.")}</p></li>
          <li><span>2023</span><p className={s.cardTitle}>{t("AI editors", "Éditeurs IA")}</p><p>{t("Cursor makes chatting with the codebase the default way to edit.", "Cursor fait du dialogue avec le code la façon normale de le modifier.")}</p></li>
          <li><span>2025</span><p className={s.cardTitle}>{t("Agents in the terminal", "Des agents dans le terminal")}</p><p>{t("Claude Code and Codex run whole tasks on their own. Claude Code passes $2.5B run rate by Feb 2026.", "Claude Code et Codex mènent seuls des tâches entières. Claude Code dépasse 2,5 Md$ de revenu annualisé en fév. 2026.")}</p></li>
          <li><span>2026</span><p className={s.cardTitle}>{t("Parallel agents, and the labs buy in", "Agents en parallèle, et rachats par les labos")}</p><p>{t("ADEs appear. SpaceX buys Cursor for ~$60B, Meta buys Conductor, Cursor becomes Grok Build.", "Les ADE apparaissent. SpaceX rachète Cursor pour ~60 Md$, Meta rachète Conductor, Cursor devient Grok Build.")}</p></li>
          <li data-now><span>2027</span><p className={s.cardTitle}>{t("The neutral workspace", "L’espace de travail neutre")}</p><p>{t("The neutral seat is empty, and agent work has spread to design, documents and always-on agents.", "La place neutre est libre, et le travail des agents s’est étendu au design, aux documents et aux agents toujours actifs.")}</p></li>
        </ol>
        <Source>{t(<>Sources: Yahoo Finance (Anthropic Series G); CNBC; SiliconANGLE; Wikipedia: Anysphere. Via {t(...REPORT)}.</>,
          <>Sources : Yahoo Finance (Anthropic, série G) ; CNBC ; SiliconANGLE ; Wikipédia : Anysphere. Via {t(...REPORT)}.</>)}</Source>
      </>
    ),
  },
  {
    id: "trends", chapter: "whyNow",
    render: ({ t }) => (
      <>
        <Title>{t("The trends that make Carbon possible, and make it needed.", "Les tendances qui rendent Carbon possible, et nécessaire.")}</Title>
        <div className={s.trends}>
          {[
            [t("Enterprise AI coding spend", "Dépenses des entreprises en code par IA"), t("~$4B", "~4 Md$"), t("$34B", "34 Md$"), t("2025 → Sep 2026, run rate", "2025 → sept. 2026, annualisé"), "Menlo Ventures"],
            [t("Developers using AI agents", "Développeurs utilisant des agents IA"), t("31%", "31 %"), t("59%", "59 %"), t("mid-2025 → Apr 2026", "mi-2025 → avr. 2026"), "Stack Overflow"],
            [t("GitHub PRs started by an agent", "PR GitHub ouvertes par un agent"), t("17%", "17 %"), t("40%+", "40 %+"), t("Mar → Sep 2026", "mars → sept. 2026"), "Octoverse"],
            [t("Codex weekly users", "Utilisateurs hebdomadaires de Codex"), t("0.6M", "0,6 M"), t("5M+", "5 M+"), t("Jan → Jun 2026", "janv. → juin 2026"), "OpenAI"],
            [t("Developers using 2+ models", "Développeurs utilisant 2 modèles ou plus"), t("50%", "50 %"), t("61%", "61 %"), t("May → Sep 2026", "mai → sept. 2026"), "Octoverse"],
            [t("Agents in the ACP registry", "Agents dans le registre ACP"), t("new", "nouveau"), "42–50+", t("launched 28 Jan → late 2026", "lancé le 28 janv. → fin 2026"), "Groundy"],
          ].map(([label, from, to, when, src]) => (
            <div key={label} className={s.trend}>
              <p className={s.trendLabel}>{label}</p>
              <p className={s.trendValues}><span>{from}</span><i>→</i><strong>{to}</strong></p>
              <p className={s.trendWhen}>{when} · {src}</p>
            </div>
          ))}
        </div>
        <Lead>{t("Running a fixed capability gets ~13x cheaper every year (Epoch AI). That is what makes Carbon's own gateway and models affordable for a small company.", "À capacité égale, faire tourner un modèle coûte ~13 fois moins cher chaque année (Epoch AI). C’est ce qui met une passerelle et des modèles maison à la portée d’une petite entreprise comme Carbon.")}</Lead>
        <Source>{t(<>Via {t(...REPORT)}, trend indicators.</>,
          <>Via {t(...REPORT)}, indicateurs de tendance.</>)}</Source>
      </>
    ),
  },
  {
    id: "customer", chapter: "market",
    render: ({ t }) => (
      <>
        <Title>{t("Who Carbon serves.", "À qui s’adresse Carbon.")}</Title>
        <div className={s.grid3}>
          <div className={s.persona}>
            <p className={s.cardKicker}>Segment 1</p>
            <p className={s.cardTitle}>{t("The multi-agent developer", "Le développeur multi-agents")}</p>
            <p className={s.personaNum}>{t(<>6.1M <small>→ 11.7M in 2029</small></>,
              <>6,1 M <small>→ 11,7 M en 2029</small></>)}</p>
            <ul className={s.list}><li>{t("Professional, runs two or more agents at once", "Professionnel, fait tourner au moins deux agents à la fois")}</li><li>{t("Drives Claude Code, Codex or another CLI Carbon supports", "Utilise Claude Code, Codex ou une autre CLI prise en charge par Carbon")}</li><li>{t("Already pays a lab $100–200 a month", "Paie déjà un labo 100 à 200 $ par mois")}</li></ul>
          </div>
          <div className={s.persona}>
            <p className={s.cardKicker}>Segment 2</p>
            <p className={s.cardTitle}>{t("The designer who codes, or will", "Le designer qui code, ou va s’y mettre")}</p>
            <p className={s.personaNum}>{t(<>0.45M <small>→ 1.1M in 2029</small></>,
              <>0,45 M <small>→ 1,1 M en 2029</small></>)}</p>
            <ul className={s.list}><li>{t("62% of designers vibe-code; 76% have used a coding agent", "62 % des designers font du vibe coding ; 76 % ont utilisé un agent de code")}</li><li>{t("Lives in Figma today, ships prototypes with agents", "Vit dans Figma aujourd’hui, livre des prototypes avec des agents")}</li><li>{t("Wants the canvas and the running code in one place", "Veut le canevas et le code en marche au même endroit")}</li></ul>
          </div>
          <div className={s.persona}>
            <p className={s.cardKicker}>{t("Buyer from mid 2027", "Client à partir de mi-2027")}</p>
            <p className={s.cardTitle}>{t("The engineering team", "L’équipe d’ingénierie")}</p>
            <p className={s.personaNum}>{t(<>906 <small>accounts in the 2029 goal</small></>,
              <>906 <small>comptes dans l’objectif 2029</small></>)}</p>
            <ul className={s.list}><li>{t("Needs shared cloud machines, admin and one bill", "A besoin de machines cloud partagées, d’administration et d’une seule facture")}</li><li>{t("Buys custom compute: ~1.5M minutes for ~$1,000 a month", "Achète du calcul sur mesure : ~1,5 M de minutes pour ~1 000 $ par mois")}</li><li>{t("North America first, then Europe", "Amérique du Nord d’abord, puis Europe")}</li></ul>
          </div>
        </div>
        <Lead>{t("North America is a fifth of the serviceable market but half the planned revenue; Europe brings 30%, the rest of the world 20%.", "L’Amérique du Nord pèse un cinquième du marché accessible mais la moitié du chiffre d’affaires prévu ; l’Europe apporte 30 %, le reste du monde 20 %.")}</Lead>
        <Source>{t(<>Sources: SlashData; JetBrains; Stack Overflow; Figma S-1; UX Tools, Spring 2026. Via {t(...REPORT)}.</>,
          <>Sources : SlashData ; JetBrains ; Stack Overflow ; Figma S-1 ; UX Tools, printemps 2026. Via {t(...REPORT)}.</>)}</Source>
      </>
    ),
  },
  {
    id: "sizing", chapter: "market",
    render: ({ t, money, usd, count, pct }) => (
      <>
        <Title>{t(<>TAM $6.6B and SAM $1.6B today; SOM {money(goal[2].arr)} ARR by 2029.</>,
          <>TAM 6,6 Md$ et SAM 1,6 Md$ aujourd’hui ; SOM {money(goal[2].arr)} d’ARR en 2029.</>)}</Title>
        <div className={s.sizing}>
          <div className={s.rings} aria-hidden>
            <div className={s.ringTam}><span>TAM</span></div>
            <div className={s.ringSam}><span>SAM</span></div>
            <div className={s.ringSom}><span>SOM</span></div>
          </div>
          <div className={s.sizingRows}>
            <div className={s.sizingRow}>
              <p className={s.cardKicker}>{t("TAM · top-down", "TAM · approche descendante")}</p>
              <p className={s.sizingNum}>{t(<>$5.1B <small>in 2026; $6.6B reconciled with bottom-up, $13.8B by 2029</small></>,
                <>5,1 Md$ <small>en 2026 ; 6,6 Md$ après recoupement, 13,8 Md$ en 2029</small></>)}</p>
              <p className={s.calc}>{t("$34.0B AI coding spend × 15% workspace share", "34,0 Md$ de dépenses en code par IA × 15 % pour l’espace de travail")}</p>
            </div>
            <div className={s.sizingRow}>
              <p className={s.cardKicker}>{t("SAM · bottom-up", "SAM · approche ascendante")}</p>
              <p className={s.sizingNum}>{t(<>$1.6B <small>in 2026, $3.1B by 2029</small></>,
                <>1,6 Md$ <small>en 2026, 3,1 Md$ en 2029</small></>)}</p>
              <p className={s.calc}>{t("34.0M weekly agent users × 30% run 2+ agents × 60% use a CLI Carbon drives = 6.12M developers, + 0.45M designers = 6.57M × $240 a year", "34,0 M d’utilisateurs d’agents par semaine × 30 % avec au moins 2 agents × 60 % sur une CLI prise en charge par Carbon = 6,12 M de développeurs, + 0,45 M de designers = 6,57 M × 240 $ par an")}</p>
            </div>
            <div className={s.sizingRow} data-som>
              <p className={s.cardKicker}>{t("SOM · the goal", "SOM · l’objectif")}</p>
              <p className={s.sizingNum}>{t(<>{goal.map((r) => money(r.arr)).join(" → ")} <small>ARR, 2027–2029</small></>,
                <>{goal.map((r) => money(r.arr)).join(" → ")} <small>d’ARR, 2027–2029</small></>)}</p>
              <p className={s.calc}>{t(<>{count(goal2029.subs)} self-serve subscribers at {usd(goal2029.arpu, 2)} a month + {count(goal2029.accts)} enterprise accounts at {usd(ENTERPRISE.price)} = {pct(goal[2].arr / SAM_2029, 1)} of the 2029 SAM</>,
                <>{count(goal2029.subs)} abonnés en libre-service à {usd(goal2029.arpu, 2)} par mois + {count(goal2029.accts)} comptes entreprise à {usd(ENTERPRISE.price)} = {pct(goal[2].arr / SAM_2029, 1)} du SAM 2029</>)}</p>
            </div>
          </div>
        </div>
        <Source>{t(<>Sources: Menlo Ventures 2026; SlashData; JetBrains; Figma S-1; subscribers and accounts from {t(...REPORT)}, at today&apos;s plan prices.</>,
          <>Sources : Menlo Ventures 2026 ; SlashData ; JetBrains ; Figma S-1 ; abonnés et comptes issus de {t(...REPORT)}, aux prix actuels des forfaits.</>)}</Source>
      </>
    ),
  },
  {
    id: "scenarios", chapter: "market",
    render: ({ t, money, usd, count, pct }) => (
      <>
        <Title>{t("Four cases: Low still builds a business, and the goal needs bigger accounts.", "Quatre scénarios : même le bas construit une entreprise, et l’objectif demande de plus gros comptes.")}</Title>
        <div className={s.split}>
          <div>
            <ArrChart />
            <Legend />
          </div>
          <table className={s.table} data-compact>
            <thead><tr><th>2029</th><th>{t("Subscribers", "Abonnés")}</th><th>{t("Enterprise", "Entreprises")}</th><th>ARR</th><th>{t("Enterprise share", "Part entreprises")}</th></tr></thead>
            <tbody>
              {SCENARIOS.map((sc) => {
                const y = sc.years[2];
                return (
                  <tr key={sc.id} data-goal={sc.id === "goal" || undefined}>
                    <th scope="row">{t(...sc.name)}</th>
                    <td>{count(y.subs)}</td>
                    <td>{t(<>{count(y.accts)} at {usd(sc.entPrice)}</>,
                      <>{count(y.accts)} à {usd(sc.entPrice)}</>)}</td>
                    <td>{money(y.ssArr + y.entArr)}</td>
                    <td>{pct(enterpriseShare(y))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Source>{t(<>Low, Medium and High are forecasts; Goal is the plan. Counts are paying customers only, from {t(...REPORT)}; ARR is at today&apos;s plan prices.</>,
          <>Bas, Moyen et Haut sont des prévisions ; Objectif est le plan. Seuls les clients payants sont comptés, d’après {t(...REPORT)} ; l’ARR est aux prix actuels des forfaits.</>)}</Source>
      </>
    ),
  },
  {
    id: "competitors", chapter: "competition",
    render: ({ t }) => (
      <>
        <Title>{t("Competitors: the labs, open-source ADEs, cloud agents and design tools.", "Concurrents : labos, ADE open source, agents cloud et outils de design.")}</Title>
        <div className={s.split}>
          <div className={s.landscape}>
            {[
              [t("Labs' own apps", "Apps des labos"), t("Claude Code desktop, Codex app, Google Antigravity, Grok Build (formerly Cursor)", "Claude Code desktop, app Codex, Google Antigravity, Grok Build (ex-Cursor)"), t("One vendor's models, bundled free in $20–200 plans", "Les modèles d’un seul éditeur, inclus dans des forfaits de 20 à 200 $")],
              [t("Open-source ADEs", "ADE open source"), "T3 Code, Orca, Emdash, Synara, Paseo, Nimbalyst", t("Free, code only; Orca and T3 Code lead on stars", "Gratuits, code uniquement ; Orca et T3 Code mènent en étoiles GitHub")],
              [t("Cloud and paid ADEs", "ADE cloud et payants"), t("Capy, Paradev, Conductor (bought by Meta)", "Capy, Paradev, Conductor (racheté par Meta)"), t("$20–200 a month for cloud machines", "20 à 200 $ par mois pour des machines cloud")],
              [t("Design tools", "Outils de design"), "Figma, Paper, pen.dev, Wonder", t("Adding agents to their own canvas", "Ajoutent des agents à leur propre canevas")],
            ].map(([group, names, note]) => (
              <div key={group} className={s.landscapeRow}><p className={s.cardTitle}>{group}</p><p>{names}</p><em>{note}</em></div>
            ))}
          </div>
          <figure className={s.mapFigure}>
          <div className={s.map}>
            <span className={s.mapTop}>↑ Code, design, docs</span>
            <span className={s.mapBottom}>{t("↓ Code only", "↓ Code uniquement")}</span>
            {MAP.map(({ name, x, y, logo: Logo, carbon, labelLeft }) => (
              <span key={name} className={s.point} data-carbon={carbon || undefined} data-left={labelLeft || undefined}
                style={{ left: `${8 + x * 8.4}%`, top: `${92 - y * 8.4}%` }}>
                {typeof Logo === "string" ? <img src={`/deck/logos/${Logo}`} alt="" /> : <Logo />}
                {name}
              </span>
            ))}
          </div>
          <figcaption className={s.mapAxis}><span>{t("← One vendor's agent", "← L’agent d’un seul éditeur")}</span><span>{t("Any agent →", "Tous les agents →")}</span></figcaption>
          </figure>
        </div>
        <Source>{t(<>Map: neutrality (one lab&apos;s agent → any agent) against scope (code only → code, design, docs and media), scored in {t(...REPORT)}.</>,
          <>Carte : neutralité (l’agent d’un seul labo → tous les agents) et périmètre (code uniquement → code, design, docs et médias), notés dans {t(...REPORT)}.</>)}</Source>
      </>
    ),
  },
  {
    id: "matrix", chapter: "competition",
    render: ({ t }) => {
      const cols = ["Carbon", "T3 Code", "Orca", "Emdash", "Capy", "Claude Code desktop", "Codex app"];
      const rows: [string, string[]][] = [
        [t("Any vendor's agent", "Agents de tous les éditeurs"), ["y", "y", "y", "y", "y", "n", "n"]],
        [t("Design canvas", "Canevas de design"), ["y", "n", "p", "n", "n", "n", "n"]],
        [t("Documents and video", "Documents et vidéo"), ["y", "n", "n", "n", "n", "p", "p"]],
        [t("Always-on agents, automations", "Agents toujours actifs, automatisations"), ["y", "n", "y", "y", "y", "n", "y"]],
        [t("Board for people and agents", "Board pour les personnes et les agents"), ["y", "n", "n", "n", "n", "n", "n"]],
        [t("Built-in browser", "Navigateur intégré"), ["y", "n", "y", "y", "p", "n", "y"]],
        [t("Remote and headless", "À distance et sans interface"), ["y", "y", "y", "p", "y", "p", "y"]],
        [t("Windows and Linux", "Windows et Linux"), [t("Beta", "Bêta"), "y", "y", "y", "y", "n", "p"]],
        [t("Open source", "Open source"), [t("Separate edition", "Édition séparée"), "MIT", "MIT", "Apache-2.0", "n", "n", t("CLI only", "CLI seule")]],
        [t("Paid tier", "Offre payante"), [t(`$${PLANS[0].price}–${PLANS[2].price}`, `${PLANS[0].price}–${PLANS[2].price} $`), "n", t("Enterprise", "Entreprises"), t("Team", "Équipe"), t("$20–200", "20–200 $"), t("Bundled", "Inclus"), t("Bundled", "Inclus")]],
      ];
      return (
        <>
          <Title>{t("Feature by feature, Carbon is the only one that goes past code.", "Fonction par fonction, Carbon est le seul à aller au-delà du code.")}</Title>
          <table className={s.matrix}>
            <thead><tr><th />{cols.map((c) => <th key={c} data-carbon={c === "Carbon" || undefined}>{c}</th>)}</tr></thead>
            <tbody>
              {rows.map(([label, cells]) => (
                <tr key={label}><th scope="row">{label}</th>{cells.map((v, i) => <td key={i} data-carbon={i === 0 || undefined}><Mark v={v} /></td>)}</tr>
              ))}
            </tbody>
          </table>
          <Source>{t(<>● shipped · ◐ partial or in another form · — not offered or not documented. December 2026. {t(...REPORT)}.</>,
            <>● livré · ◐ en partie ou sous une autre forme · — non proposé ou non documenté. Décembre 2026. D’après {t(...REPORT)}.</>)}</Source>
        </>
      );
    },
  },
  {
    id: "advantages", chapter: "competition",
    render: (copy) => {
      const { t, pct } = copy;
      return (
      <>
        <Title>{t("Five advantages, each one hard for a lab or a code-only ADE to copy.", "Cinq avantages, tous difficiles à copier pour un labo ou un ADE limité au code.")}</Title>
        <ol className={s.advantages}>
          <li><p className={s.cardTitle}>{t("Neutral by construction", "Neutre par construction")}</p><p>{t("Carbon spawns the official, unmodified agent CLIs, the setup Anthropic's terms allow, so users keep their own subscriptions. No lab can be neutral about its rivals. Carbon's own agent CLI will be one choice among all the others.", "Carbon lance les CLI d’agents officielles, non modifiées, comme les conditions d’Anthropic l’autorisent : les utilisateurs gardent leurs abonnements. Aucun labo ne peut être neutre face à ses rivaux. La CLI d’agent de Carbon sera un choix parmi d’autres.")}</p></li>
          <li><p className={s.cardTitle}>{t("Beyond code", "Au-delà du code")}</p><p>{t("The only ADE with a design canvas, Pages, slides and video beside the agents. It opens a second market of designers who code.", "Le seul ADE avec un canevas de design, des Pages, des diapositives et de la vidéo à côté des agents. Il ouvre un deuxième marché : les designers qui codent.")}</p></li>
          <li><p className={s.cardTitle}>{t("Always on", "Toujours actif")}</p><p>{t("Sessions outlive the app, Atoms keep a memory and routines, and Board gives people and agents one place to hand off work.", "Les sessions survivent à l’app, les Atoms gardent une mémoire et des routines, et Board donne aux personnes et aux agents un seul endroit où se passer le relais.")}</p></li>
          <li><p className={s.cardTitle}>{t("Cheaper compute", "Un calcul moins cher")}</p><p>{t(<>Machines run on Carbon&apos;s VM provider, which leaves a {pct(goal[2].grossMargin)} gross margin in 2029 with every Brain full. On a retail sandbox, every plan would lose money.</>,
            <>Les machines tournent chez le fournisseur de VM de Carbon, ce qui laisse {pct(goal[2].grossMargin)} de marge brute en 2029, tous les Brains pleins. Sur un sandbox au prix public, chaque forfait perdrait de l’argent.</>)}</p></li>
          <li><p className={s.cardTitle}>{t("Built to outlast", "Conçu pour durer")}</p><p>{t("Local first, with a separate Apache-2.0 edition. Bloop and Terragon shut down; Conductor announced a shutdown, then reversed it. “It keeps working if we disappear” is a reason to choose Carbon.", "Local d’abord, avec une édition séparée sous Apache-2.0. Bloop et Terragon ont fermé ; Conductor a annoncé sa fermeture, puis y a renoncé. « Ça continue de marcher si nous disparaissons » est une raison de choisir Carbon.")}</p></li>
        </ol>
      </>
      );
    },
  },
  {
    id: "lineup", chapter: "product",
    render: ({ t }) => (
      <>
        <Title>{t("The product line-up.", "La gamme de produits.")}</Title>
        <div className={s.grid4}>
          <div className={s.card}>
            <p className={s.cardKicker}>{t("Form factor", "Formats")}</p>
            <ul className={s.list}><li>{t("Desktop app: macOS; Windows and Linux in beta", "App desktop : macOS ; Windows et Linux en bêta")}</li><li>{t("Carbon server: runs headless on a Mac or a Linux box", "Serveur Carbon : sans interface, sur un Mac ou un serveur Linux")}</li><li>{t("Carbon for iPhone (early)", "Carbon pour iPhone (début)")}</li><li>{t(<>The <code>carbon</code> CLI, for people and agents</>,
              <>La CLI <code>carbon</code>, pour les personnes et les agents</>)}</li><li>{t("Carbon Cloud machines (paid plans)", "Machines Carbon Cloud (forfaits payants)")}</li></ul>
          </div>
          <div className={s.card}>
            <p className={s.cardKicker}>{t("Features", "Fonctionnalités")}</p>
            <ul className={s.list}><li>{t("Sessions and crews, a worktree each", "Sessions et crews, un worktree chacune")}</li><li>{t("Changes, pull requests, Linear and GitHub issues", "Modifications, pull requests, issues Linear et GitHub")}</li><li>{t("Design canvas: Figma import, vectors, React layers, code out", "Canevas de design : import Figma, vecteurs, calques React, export en code")}</li><li>{t("Spaces: Pages, slides, video", "Spaces : Pages, diapositives, vidéo")}</li><li>{t("Atoms, Board, automations, browser, dictation", "Atoms, Board, automatisations, navigateur, dictée")}</li><li>{t("Carbon Brain: one memory for the team, in development", "Carbon Brain : une mémoire pour l’équipe, en développement")}</li></ul>
          </div>
          <div className={s.card}>
            <p className={s.cardKicker}>Architecture</p>
            <ul className={s.list}><li>{t("Tauri 2 with a Rust core and a React UI", "Tauri 2, un cœur en Rust et une interface React")}</li><li>{t("One event model maps every agent's wire format, so a new agent is one mapper", "Un seul modèle d’événements traduit le format de chaque agent : un nouvel agent = un traducteur")}</li><li>{t("A background server owns the sessions; the app is its client", "Un serveur en arrière-plan détient les sessions ; l’app est son client")}</li><li>{t("Remote servers over SSH, updated in place", "Serveurs distants par SSH, mis à jour sur place")}</li></ul>
          </div>
          <div className={s.card}>
            <p className={s.cardKicker}>{t("Intellectual property", "Propriété intellectuelle")}</p>
            <ul className={s.list}><li>{t("Free app, with a separate Apache-2.0 edition: the moat is brand, design and pace, not the licence", "App gratuite, avec une édition séparée sous Apache-2.0 : l’avantage tient à la marque, au design et au rythme, pas à la licence")}</li><li>{t("The Carbon brand and the Carbon Sans typeface", "La marque Carbon et la police Carbon Sans")}</li><li>{t("Know-how across six agent protocols", "Savoir-faire sur six protocoles d’agents")}</li><li>{t("Future: Carbon's agent CLI, infrastructure, gateway, coding and design models stay proprietary", "À venir : la CLI d’agent, l’infrastructure, la passerelle et les modèles de code et de design de Carbon restent propriétaires")}</li></ul>
          </div>
        </div>
      </>
    ),
  },
  {
    id: "roadmap", chapter: "product",
    render: ({ t }) => (
      <>
        <Title>{t("Roadmap: the cloud and teams now, then the stack beneath.", "Feuille de route : le cloud et les équipes maintenant, puis les couches du dessous.")}</Title>
        <ol className={s.roadmap}>
          <li data-done><span>{t("Shipped · 2026", "Livré · 2026")}</span><p className={s.cardTitle}>{t("The workspace", "L’espace de travail")}</p><p>{t("Every agent in one app, a worktree per session, changes and PRs, issues, crew, browser, sessions that outlive the app, Linux servers, remote access, the CLI. Then a redesign and the Product Hunt launch.", "Tous les agents dans une app, un worktree par session, modifications et PR, issues, crew, navigateur, sessions qui survivent à l’app, serveurs Linux, accès distant, la CLI. Puis une refonte et le lancement sur Product Hunt.")}</p></li>
          <li data-now><span>{t("Now", "Maintenant")}</span><p className={s.cardTitle}>{t("Cloud, teams and Carbon Brain", "Cloud, équipes et Carbon Brain")}</p><p>{t("Simpler sign-in and machine sizes on Carbon Cloud. Projects, Pages, canvases and Atoms shared with a team. Carbon Brain in development: a team's documents, synced and ready for every agent.", "Connexion et tailles de machines plus simples sur Carbon Cloud. Projets, Pages, canevas et Atoms partagés en équipe. Carbon Brain en développement : les documents d’une équipe, synchronisés et prêts pour chaque agent.")}</p></li>
          <li><span>{t("H1 2027", "S1 2027")}</span><p className={s.cardTitle}>{t("Cloud plans and every desktop", "Forfaits cloud et tous les desktops")}</p><p>{t("Plus, Pro and Max on a VM provider. Windows and Linux leave beta. Atoms, Board and the iPhone app go stable.", "Plus, Pro et Max chez un fournisseur de VM. Windows et Linux sortent de bêta. Atoms, Board et l’app iPhone passent en version stable.")}</p></li>
          <li><span>{t("Mid 2027", "Mi-2027")}</span><p className={s.cardTitle}>{t("Enterprise plans and features", "Forfaits et fonctions entreprise")}</p><p>{t("Custom compute minutes, admin and one bill. Shared Atoms, Carbon Mods, design alternatives.", "Minutes de calcul sur mesure, administration et une seule facture. Atoms partagés, Carbon Mods, variantes de design.")}</p></li>
          <li><span>2028</span><p className={s.cardTitle}>{t("Own infra and AI gateway", "Infra et passerelle IA maison")}</p><p>{t("Carbon's own machines take over from the VM provider where they cost less. The gateway routes each request to the cheapest model that fits.", "Les machines de Carbon remplacent le fournisseur de VM là où elles coûtent moins cher. La passerelle envoie chaque requête au modèle adapté le moins cher.")}</p></li>
          <li><span>2029</span><p className={s.cardTitle}>{t("Carbon coding & design models", "Modèles Carbon de code et de design")}</p><p>{t("Models trained by Carbon, served inside Carbon, as Cursor did with Composer.", "Des modèles entraînés par Carbon, servis dans Carbon, comme Cursor l’a fait avec Composer.")}</p></li>
        </ol>
      </>
    ),
  },
  {
    id: "revenue", chapter: "model",
    render: ({ t, pct }) => (
      <>
        <Title>{t("Free app, paid cloud.", "App gratuite, cloud payant.")}</Title>
        <div className={s.grid4}>
          <div className={s.card}><p className={s.cardKicker}>{t("Free to download", "Gratuit à télécharger")}</p><p className={s.cardTitle}>{t("The app", "L’app")}</p><p>{t("Every local feature, the user's own agent subscriptions. A separate edition is open source under Apache-2.0. This is distribution, not revenue.", "Toutes les fonctions locales, les abonnements d’agents de l’utilisateur. Une édition séparée est open source sous Apache-2.0. C’est de la distribution, pas du revenu.")}</p></div>
          <div className={s.card} data-accent><p className={s.cardKicker}>{t("Subscriptions · now", "Abonnements · maintenant")}</p><p className={s.cardTitle}>{t("Cloud plans", "Forfaits cloud")}</p><p>{t(<>Plus, Pro and Max sell machine minutes from a VM provider, AI credits and, once it ships, documents synced to Carbon Brain. In the goal: {pct(1 - enterpriseShare(goal2029))} of ARR in 2029.</>,
            <>Plus, Pro et Max vendent des minutes machine d’un fournisseur de VM, des crédits IA et, dès sa sortie, des documents synchronisés avec Carbon Brain. Dans l’objectif : {pct(1 - enterpriseShare(goal2029))} de l’ARR en 2029.</>)}</p></div>
          <div className={s.card} data-accent><p className={s.cardKicker}>{t("Enterprise · mid 2027", "Entreprises · mi-2027")}</p><p className={s.cardTitle}>{t("Custom compute", "Calcul sur mesure")}</p><p>{t(<>Minutes and credits sized per team, ~$1,000 a month on average. {goalYears.map((y) => pct(enterpriseShare(y))).join(" → ")} of ARR in the goal.</>,
            <>Minutes et crédits adaptés à chaque équipe, ~1 000 $ par mois en moyenne. {goalYears.map((y) => pct(enterpriseShare(y))).join(" → ")} de l’ARR dans l’objectif.</>)}</p></div>
          <div className={s.card} data-next><p className={s.cardKicker}>{t("Next · 2028+", "Ensuite · 2028+")}</p><p className={s.cardTitle}>{t("Infrastructure, gateway and models", "Infrastructure, passerelle et modèles")}</p><p>{t("Higher margin on owned machines and routed inference, then Carbon's own models. Not counted in any figure in this deck.", "Plus de marge sur des machines à soi et une inférence routée, puis les modèles de Carbon. Non compté dans les chiffres de ce deck.")}</p></div>
        </div>
        <Lead>{t("Users already pay a lab $100–200 a month. Carbon charges for what labs don't sell: machines that run any agent, at a price its VM provider makes possible.", "Les utilisateurs paient déjà un labo 100 à 200 $ par mois. Carbon facture ce que les labos ne vendent pas : des machines qui font tourner n’importe quel agent, à un prix que permet son fournisseur de VM.")}</Lead>
      </>
    ),
  },
  {
    id: "pricing", chapter: "model",
    render: (copy) => {
      const { t, usd, count } = copy;
      return (
      <>
        <Title>{t("Pricing: machines, AI credits and a shared Brain.", "Tarifs : des machines, des crédits IA et un Brain partagé.")}</Title>
        <div className={s.prices}>
          <div className={s.price}>
            <p className={s.cardTitle}>{t("Free", "Gratuit")}</p><p className={s.priceNum}>{usd(0)}</p>
            <ul className={s.list}><li>{t("The whole app, free to download", "Toute l’app, gratuite à télécharger")}</li><li>{t("Your Mac or your own servers", "Votre Mac ou vos propres serveurs")}</li><li>{t("Your own agent subscriptions", "Vos propres abonnements d’agents")}</li></ul>
          </div>
          {PLANS.map((p) => (
            <div key={p.name} className={s.price} data-accent={p.name === "Pro" || undefined}>
              <p className={s.cardTitle}>{p.name}</p><p className={s.priceNum}>{usd(p.price)}<small>{t("/mo", "/mois")}</small></p>
              <ul className={s.list}>
                <li>{t(<>{count(p.minutes)} machine minutes, ~{count(p.minutes / 60)} hours on a small machine</>,
                  <>{count(p.minutes)} minutes machine, ~{count(p.minutes / 60)} heures sur une petite machine</>)}</li>
                <li>{t(<>{usd(p.credits)} of AI credits</>,
                  <>{usd(p.credits)} de crédits IA</>)}</li>
                <li>{t(<>{count(p.documents)} documents synced to Carbon Brain</>,
                  <>{count(p.documents)} documents synchronisés avec Carbon Brain</>)}</li>
              </ul>
              <p className={s.margin}>{t(<>Gross margin {marginText(copy, p)}</>,
                <>Marge brute {marginText(copy, p)}</>)}</p>
            </div>
          ))}
          <div className={s.price}>
            <p className={s.cardTitle}>{t("Enterprise", "Entreprises")}</p><p className={s.priceNum}>{t("Custom", "Sur devis")}</p>
            <ul className={s.list}><li>{t("~1.5M minutes for ~$1,000/mo", "~1,5 M de minutes pour ~1 000 $/mois")}</li><li>{t("AI credits worth the price", "Des crédits IA de la valeur du prix")}</li><li>{t("Documents sized to the team", "Documents adaptés à l’équipe")}</li><li>{t("From mid 2027", "À partir de mi-2027")}</li></ul>
            <p className={s.margin}>{t(<>Gross margin {marginText(copy, ENTERPRISE)}</>,
              <>Marge brute {marginText(copy, ENTERPRISE)}</>)}</p>
          </div>
        </div>
        <Source>{t(<>Carbon Brain is in development; its document limits and costs are proposals. Margins with AI credits fully used (they cost Carbon a tenth of face value), every document synced and 75–85% of machine minutes used. Minutes are weighted by machine size. Machine costs from {t(...REPORT)}.</>,
          <>Carbon Brain est en développement ; ses limites de documents et ses coûts sont des propositions. Marges avec les crédits IA entièrement utilisés (ils coûtent à Carbon un dixième de leur valeur), tous les documents synchronisés et 75 à 85 % des minutes machine utilisées. Les minutes sont pondérées par la taille de la machine. Coûts des machines d’après {t(...REPORT)}.</>)}</Source>
      </>
      );
    },
  },
  {
    id: "ltv", chapter: "model",
    render: ({ t, usd, pct }) => (
      <>
        <Title>{t("Average account size and lifetime value.", "Taille moyenne d’un compte et valeur vie client.")}</Title>
        <div className={s.grid2}>
          <div className={s.card}>
            <p className={s.cardKicker}>{t("Self-serve subscriber", "Abonné en libre-service")}</p>
            <div className={s.kv}>
              <p><span>{t("Average price, 2027 → 2029", "Prix moyen, 2027 → 2029")}</span><strong>{t(<>{usd(goalYears[0].arpu, 2)} → {usd(goal2029.arpu, 2)} a month</>,
                <>{usd(goalYears[0].arpu, 2)} → {usd(goal2029.arpu, 2)} par mois</>)}</strong></p>
              <p><span>{t("Plan mix, 2029", "Répartition des forfaits, 2029")}</span><strong>{PLANS.map((p, i) => `${pct(goal2029.mix[i])} ${p.name}`).join(" · ")}</strong></p>
              <p><span>{t("Gross margin after fees, hosting and Brain", "Marge brute après frais, hébergement et Brain")}</span><strong>{pct(selfServeMargin)}</strong></p>
              <p><span>{t(<>Monthly churn <Tag kind="assumption" /></>,
                <>Attrition mensuelle <Tag kind="assumption" /></>)}</span><strong>{pct(ASSUMPTIONS.churn.selfServe)}</strong></p>
              <p data-total><span>{t("Lifetime value (gross profit)", "Valeur vie client (marge brute)")}</span><strong>{usd(ltvSelfServe)}</strong></p>
              <p><span>{t("Most it can pay to win one, at 3:1", "Coût d’acquisition maximal, à 3:1")}</span><strong>{usd(ltvSelfServe / 3)}</strong></p>
            </div>
          </div>
          <div className={s.card}>
            <p className={s.cardKicker}>{t("Enterprise account", "Compte entreprise")}</p>
            <div className={s.kv}>
              <p><span>{t("Average price, goal", "Prix moyen, objectif")}</span><strong>{t("$1,000 a month · $12,000 a year", "1 000 $ par mois · 12 000 $ par an")}</strong></p>
              <p><span>{t("Compute included", "Calcul inclus")}</span><strong>{t("1.5M minutes + $1,000 of credits", "1,5 M de minutes + 1 000 $ de crédits")}</strong></p>
              <p><span>{t("Gross margin after fees, hosting and Brain", "Marge brute après frais, hébergement et Brain")}</span><strong>{pct(entMargin)}</strong></p>
              <p><span>{t(<>Monthly churn <Tag kind="assumption" /></>,
                <>Attrition mensuelle <Tag kind="assumption" /></>)}</span><strong>{pct(ASSUMPTIONS.churn.enterprise, 1)}</strong></p>
              <p data-total><span>{t("Lifetime value (gross profit)", "Valeur vie client (marge brute)")}</span><strong>{usd(ltvEnterprise)}</strong></p>
              <p><span>{t("Most it can pay to win one, at 3:1", "Coût d’acquisition maximal, à 3:1")}</span><strong>{usd(ltvEnterprise / 3)}</strong></p>
            </div>
          </div>
        </div>
        <Source>{t("Lifetime value = monthly price × gross margin ÷ monthly churn. Churn rates are assumptions until Carbon has its own cohorts.", "Valeur vie client = prix mensuel × marge brute ÷ attrition mensuelle. Les taux d’attrition sont des hypothèses tant que Carbon n’a pas ses propres cohortes.")}</Source>
      </>
    ),
  },
  {
    id: "distribution", chapter: "model",
    render: ({ t }) => (
      <>
        <Title>{t("Distribution: the free app brings them in, the cloud converts, teams expand.", "Distribution : l’app gratuite attire, le cloud convertit, les équipes étendent.")}</Title>
        <div className={s.funnel}>
          {[
            [t("Discover", "Découvrir"), t("GitHub, Product Hunt (18 Dec), carbonhq.sh, docs, showcase, newsletter, X", "GitHub, Product Hunt (18 déc.), carbonhq.sh, docs, showcase, newsletter, X")],
            [t("Adopt", "Adopter"), t("The free app, with the agent subscriptions they already pay for", "L’app gratuite, avec les abonnements d’agents déjà payés")],
            [t("Convert", "Convertir"), t("In-app upgrade when a session needs a machine: run with the laptop closed, bigger machines, AI credits", "Passage au payant dans l’app quand une session a besoin d’une machine : travailler ordinateur fermé, machines plus grosses, crédits IA")],
            [t("Expand", "Étendre"), t("Teams share Atoms and Board; founder-led enterprise sales from mid 2027, a first account executive in 2028", "Les équipes partagent Atoms et Board ; ventes entreprise par les fondateurs dès mi-2027, un premier poste commercial en 2028")],
          ].map(([step, body], i) => (
            <div key={step} className={s.funnelStep}><span>{i + 1}</span><p className={s.cardTitle}>{step}</p><p>{body}</p></div>
          ))}
        </div>
        <div className={s.pipeline}>
          <p className={s.cardKicker}>{t(<>Customer and pipeline list <Tag kind="placeholder" /></>,
            <>Liste des clients et du pipeline <Tag kind="placeholder" /></>)}</p>
          <table className={s.table} data-compact>
            <thead><tr><th>{t("Account", "Compte")}</th><th>Segment</th><th>{t("Plan", "Forfait")}</th><th>{t("Stage", "Étape")}</th></tr></thead>
            <tbody>
              {[1, 2, 3].map((n) => (
                <tr key={n} data-placeholder><td>{t(<>Design partner {n}</>,
                  <>Design partner {n}</>)}</td><td>—</td><td>—</td><td>—</td></tr>
              ))}
            </tbody>
          </table>
          <p className={s.note}>{t("Carbon is free to download and in beta, with no paid plans live yet. This list fills in once cloud plans launch.", "Carbon est gratuit à télécharger et en bêta, sans forfait payant en ligne pour l’instant. Cette liste se remplira au lancement des forfaits cloud.")}</p>
        </div>
      </>
    ),
  },
  {
    id: "founder", chapter: "team",
    render: ({ t }) => (
      <>
        <Title>{t("Founders and management.", "Fondateurs et direction.")}</Title>
        <div className={s.team}>
          <div className={s.founders}>
            <div className={s.founder}>
              <img className={s.portrait} src="/deck/matthieu.jpg" alt="" width={80} height={80} />
              <div>
                <p className={s.founderName}>Matthieu Duchatellier</p>
                <p className={s.cardKicker}>{t("Founder and Head of Product", "Fondateur, direction produit")}</p>
                <ul className={s.list}>
                  <li>{t("Built Carbon end to end and designed the Carbon Sans typeface", "A créé Carbon de bout en bout et dessiné la police Carbon Sans")}</li>
                  <li>{t("Co-founder and product designer, Wondertale, Oct 2024 – Dec 2026: helped clients bring in $3M of revenue and funding", "Cofondateur et product designer, Wondertale, oct. 2024 – déc. 2026 : a aidé des clients à générer 3 M$ de revenus et de financements")}</li>
                  <li>{t("Product marketing manager, Xllence, 2024–2025: grew traffic 210% across subsidiaries", "Product marketing manager, Xllence, 2024–2025 : trafic en hausse de 210 % sur l’ensemble des filiales")}</li>
                  <li>{t("Marketing manager, Avico, 2023–2024: owned the marketing campaigns and design for communications", "Marketing manager, Avico, 2023–2024 : responsable des campagnes marketing et du design de la communication")}</li>
                  <li>{t("Also built Forge, an agentic issue tracker, and Atrium, an agentic CRM", "A aussi créé Forge, un outil de suivi d’issues agentique, et Atrium, un CRM agentique")}</li>
                  <li>{t("MSc Product Management and UX Design, SKEMA × Politecnico di Milano", "MSc Product Management et UX Design, SKEMA × Politecnico di Milano")}</li>
                </ul>
                <p className={s.note}>matthieu.pm · x.com/matthieu_pm · github.com/matthieu-pm</p>
              </div>
            </div>
            <div className={s.founder}>
              <img className={s.portrait} src="/deck/lucas.jpg" alt="" width={80} height={80} />
              <div>
                <p className={s.founderName}>Lucas Huang</p>
                <p className={s.cardKicker}>{t("Founder and Head of Design", "Fondateur, direction design")}</p>
                <ul className={s.list}>
                  <li>{t("Designed Carbon's visual branding and built the website", "A conçu l’identité visuelle de Carbon et réalisé le site web")}</li>
                  <li>{t("Built an AI product to save and reproduce designs and animations directly in code", "A créé un produit IA pour enregistrer et reproduire des designs et des animations directement en code")}</li>
                  <li>{t("Freelance product designer, LuHu, 2023–2025", "Product designer freelance, LuHu, 2023–2025")}</li>
                  <li>{t("Founding designer, Hyperloop Global, 2022–2023: owned its design system, after a year as design lead", "Founding designer, Hyperloop Global, 2022–2023 : responsable du design system, après un an comme design lead")}</li>
                  <li>{t("UX lead, mobile, VoGro, 2020–2021: led the mobile app from zero to MVP", "UX lead mobile, VoGro, 2020–2021 : a mené l’app mobile de zéro au MVP")}</li>
                  <li>{t("MSc Product Management and UX Design, SKEMA × Politecnico di Milano", "MSc Product Management et UX Design, SKEMA × Politecnico di Milano")}</li>
                  <li>{t("BA Global Business and Digital Arts, University of Waterloo", "BA Global Business and Digital Arts, université de Waterloo")}</li>
                </ul>
                <p className={s.note}>itslucas.works · linkedin.com/in/lucasjlhuang</p>
              </div>
            </div>
          </div>
          <div className={s.hires}>
            <p className={s.cardKicker}>{t(<>Open roles <Tag kind="placeholder" /></>,
              <>Postes ouverts <Tag kind="placeholder" /></>)}</p>
            <div className={s.roles}>
              {[t("Chief Technology Officer", "Direction technique (CTO)"), t("Founding Sales, Global", "Ventes monde, équipe fondatrice"), t("Founding Marketing, Global", "Marketing monde, équipe fondatrice"), t("Founding engineer, Desktop", "Founding engineer, desktop"), t("Founding engineer, Cloud", "Founding engineer, cloud"), t("Founding engineer, Mobile", "Founding engineer, mobile"), t("Design engineer, canvas", "Design engineer, canevas"), t("Developer community lead", "Responsable communauté développeurs")].map((role) => (
                <div key={role} className={s.slot}>{role}</div>
              ))}
            </div>
          </div>
        </div>
      </>
    ),
  },
  {
    id: "raise", chapter: "funding",
    render: (copy) => {
      const { t, money, short, count, pct } = copy;
      return (
      <>
        <Title wide>{t(<>If we raise {short(ASSUMPTIONS.financing)}: hire from January 2027, with cash in reserve. <Tag /></>,
          <>Si nous levons {short(ASSUMPTIONS.financing)} : recruter dès janvier 2027, avec de la trésorerie en réserve. <Tag /></>)}</Title>
        <div className={s.split}>
          <div>
            <p className={s.cardTitle}>{t("What the money changes", "Ce que l’argent change")}</p>
            <ul className={s.list}>
              <li>{t(<>Salaries start in January 2027. The team ends the year at {range(copy, MAIN_CASES, (c) => c[0].headcount, count)} people, against {range(copy, BOOTSTRAP_CASES, (c) => c[0].headcount, count)} if we bootstrap.</>,
                <>Les salaires démarrent en janvier 2027. L’équipe finit l’année à {range(copy, MAIN_CASES, (c) => c[0].headcount, count)} personnes, contre {range(copy, BOOTSTRAP_CASES, (c) => c[0].headcount, count)} en bootstrap.</>)}</li>
              <li>{t(<>Marketing starts in the first year in every case: up to {money(Math.max(...MAIN_CASES.map((c) => c.results[0].marketing)))}, against {money(Math.max(...BOOTSTRAP_CASES.map((c) => c.results[0].marketing)))} if we bootstrap.</>,
                <>Le marketing démarre la première année dans tous les scénarios : jusqu’à {money(Math.max(...MAIN_CASES.map((c) => c.results[0].marketing)))}, contre {money(Math.max(...BOOTSTRAP_CASES.map((c) => c.results[0].marketing)))} en bootstrap.</>)}</li>
              <li>{t(<>A slow start is survivable. Revenue covers costs every year in the plan, so most of the {short(ASSUMPTIONS.financing)} stays in the bank.</>,
                <>Un démarrage lent reste supportable. Les revenus couvrent les coûts chaque année du plan : l’essentiel des {short(ASSUMPTIONS.financing)} reste en banque.</>)}</li>
            </ul>
          </div>
          <table className={s.table} data-compact>
            <thead><tr><th />{MAIN_CASES.map((c) => <th key={c.id}>{t(...c.name)}</th>)}</tr></thead>
            <tbody>
              {([
                [t("ARR, end of 2027", "ARR, fin 2027"), (c) => money(c[0].arr)],
                [t("Team, end of 2027", "Équipe, fin 2027"), (c) => count(c[0].headcount)],
                [t("Lowest year-end cash", "Trésorerie de fin d’année la plus basse"), (c) => money(Math.min(...c.map((r) => r.cash)))],
                [t("Months funded, no revenue", "Mois financés, sans revenu"), (c) => count(Math.floor(monthsFunded(c[0])))],
                [t("ARR, end of 2029", "ARR, fin 2029"), (c) => money(c[2].arr)],
                [t("Net income, 2029", "Résultat net, 2029"), (c) => money(c[2].netIncome)],
                [t("Team, end of 2029", "Équipe, fin 2029"), (c) => count(c[2].headcount)],
              ] as [string, (c: readonly YearResult[]) => string][]).map(([label, get]) => (
                <tr key={label}><th scope="row">{label}</th>{MAIN_CASES.map((c) => <td key={c.id}>{get(c.results)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className={s.callouts}>
          <p>{t(<><strong>{money(RESULTS.mid[2].arr)}</strong> of ARR at the end of 2029 in the Medium case, against {money(BOOTSTRAP_CASES[1].results[2].arr)} if we bootstrap.</>,
            <><strong>{money(RESULTS.mid[2].arr)}</strong> d’ARR fin 2029 dans le scénario Moyen, contre {money(BOOTSTRAP_CASES[1].results[2].arr)} en bootstrap.</>)}</p>
          <p>{t(<><strong>{count(Math.floor(monthsFunded(RESULTS.mid[0])))} months</strong> is how long the cash would pay the 2027 team, tools and marketing in the Medium case with no revenue at all.</>,
            <><strong>{count(Math.floor(monthsFunded(RESULTS.mid[0])))} mois</strong> d’équipe, d’outils et de marketing de 2027 seraient couverts dans le scénario Moyen, sans aucun revenu.</>)}</p>
        </div>
        <Source>{t(<>This is the main plan: the financials that follow assume {short(ASSUMPTIONS.financing)} arrives in 2027. The Bootstrap chapter shows the company without it, and assumes {pct(BOOTSTRAP.growth)} of the customers. The terms of the round are not set.</>,
          <>C’est le plan principal : les finances qui suivent supposent que {short(ASSUMPTIONS.financing)} arrivent en 2027. Le chapitre Bootstrap montre l’entreprise sans cet argent, avec {pct(BOOTSTRAP.growth)} des clients. Les conditions du tour ne sont pas fixées.</>)}</Source>
      </>
      );
    },
  },
  {
    id: "scenario-charts", chapter: "financials",
    render: ({ t, money }) => (
      <>
        <Title wide>{t(<>Four scenarios, side by side: the goal reaches {money(goal[2].revenue)} of revenue in 2029.</>,
          <>Quatre scénarios côte à côte : l’objectif atteint {money(goal[2].revenue)} de chiffre d’affaires en 2029.</>)}</Title>
        <div className={s.lineGrid}>
          <ScenarioLines title={t("Revenue", "Chiffre d’affaires")} get={(r) => r.revenue} min={3e5} max={2e8} ticks={[1e6, 1e7, 1e8]} />
          <ScenarioLines title={t("Total costs, before research credit", "Coûts totaux, avant crédit d’impôt recherche")} get={(r) => r.cogs + r.fees + r.opex + r.cir} min={3e5} max={1.2e8} ticks={[1e6, 1e7, 1e8]} />
          <ScenarioLines title={t("Net income", "Résultat net")} get={(r) => r.netIncome} min={6e3} max={5e7} ticks={[1e4, 1e5, 1e6, 1e7]} />
          <ScenarioLines title={t("Cash, year-end", "Trésorerie en fin d’année")} get={(r) => r.cash} min={1e6} max={1.2e8} ticks={[1e6, 1e7, 1e8]} />
        </div>
        <Source>{t("Log scale: each gridline is ten times the one below. The next slides give every figure.", "Échelle logarithmique : chaque ligne vaut dix fois celle du dessous. Les diapositives suivantes donnent tous les chiffres.")}</Source>
      </>
    ),
  },
  {
    id: "pnl", chapter: "financials",
    render: ({ t }) => (
      <>
        <Title wide>{t("P&L: profitable every year in every case, with hiring and marketing paced by revenue.", "Compte de résultat : bénéficiaire chaque année dans tous les scénarios, recrutement et marketing au rythme du chiffre d’affaires.")}</Title>
        <Statement rows={PNL_ROWS} />
      </>
    ),
  },
  {
    id: "costs", chapter: "financials",
    render: ({ t, usd, count, pct }) => (
      <>
        <Title wide>{t("Costs: every line the company pays, from machines to the team's AI plans.", "Coûts : tout ce que paie l’entreprise, des machines aux outils de l’équipe.")}</Title>
        <Statement rows={COST_ROWS} />
        <Source>{t(<>Proposals. AI plans: Claude, Codex and Gemini at $200 a month each for engineers ({pct(ASSUMPTIONS.engineerShare)} of the team), Claude and Codex at $100 each for everyone else. AI credits cost a tenth of face value. Carbon Brain costs ${PLANS.map((p) => p.brain).join(", $")} a month on Plus, Pro and Max with every document synced, and {usd(ENTERPRISE.brain)} per enterprise account. Neon ${count(ASSUMPTIONS.neon.fixed / 1000)}k a year + {usd(ASSUMPTIONS.neon.perUser, 2)} per user a month, Cloudflare ${count(ASSUMPTIONS.cloudflare.fixed / 1000)}k + {usd(ASSUMPTIONS.cloudflare.perUser, 2)}, an enterprise account counting as {ASSUMPTIONS.enterpriseSeats} users. Google Workspace {usd(ASSUMPTIONS.workspacePerUser)} and Ramp Plus {usd(ASSUMPTIONS.rampPerUser)} per user a month. Other software (GitHub, Linear, Figma) {usd(ASSUMPTIONS.otherSoftwarePerHead)} per person a year. Tools, Neon and Cloudflare are sized for 2027, then grow 3x a year in Low and 2x in the other cases.</>,
          <>Propositions. Abonnements IA : Claude, Codex et Gemini à 200 $ par mois chacun pour les ingénieurs ({pct(ASSUMPTIONS.engineerShare)} de l’équipe), Claude et Codex à 100 $ chacun pour les autres. Les crédits IA coûtent un dixième de leur valeur. Carbon Brain coûte {PLANS.map((p) => usd(p.brain)).join(", ")} par mois sur Plus, Pro et Max, tous documents synchronisés, et {usd(ENTERPRISE.brain)} par compte entreprise. Neon {count(ASSUMPTIONS.neon.fixed / 1000)} k$ par an + {usd(ASSUMPTIONS.neon.perUser, 2)} par utilisateur et par mois, Cloudflare {count(ASSUMPTIONS.cloudflare.fixed / 1000)} k$ + {usd(ASSUMPTIONS.cloudflare.perUser, 2)}, un compte entreprise valant {ASSUMPTIONS.enterpriseSeats} utilisateurs. Google Workspace {usd(ASSUMPTIONS.workspacePerUser)} et Ramp Plus {usd(ASSUMPTIONS.rampPerUser)} par utilisateur et par mois. Autres logiciels (GitHub, Linear, Figma) {usd(ASSUMPTIONS.otherSoftwarePerHead)} par personne et par an. Outils, Neon et Cloudflare sont calibrés pour 2027, puis triplent par an en Bas et doublent dans les autres.</>)}</Source>
      </>
    ),
  },
  {
    id: "taxes", chapter: "financials",
    render: ({ t, pct }) => (
      <>
        <Title wide>{t("Taxes: France's credits about cancel its payroll charges; the US taxes early, spreading French research over 15 years.", "Impôts : les crédits français compensent à peu près les charges sociales ; les États-Unis taxent tôt, car ils étalent la recherche française sur 15 ans.")}</Title>
        <Statement rows={TAX_ROWS} />
        <Source>{t(<>Proposal: a Delaware company sells; a French subsidiary employs the team and bills it costs + {pct(ASSUMPTIONS.tax.markup)}, so French corporate tax ({pct(ASSUMPTIONS.tax.franceRate)}) falls on that markup. Employer charges {pct(ASSUMPTIONS.tax.employerCharges)} of gross. JEI exempts ~{pct(ASSUMPTIONS.tax.jeiRate)} of R&D salaries, capped at €240,300 a year; CIR is {pct(ASSUMPTIONS.tax.cirRate)} of R&D staff cost + {pct(ASSUMPTIONS.tax.cirOverhead)}, refunded the next year. US: {pct(ASSUMPTIONS.tax.federalRate)} federal, ~{pct(ASSUMPTIONS.tax.stateRate)} state on the {pct(ASSUMPTIONS.tax.usRevenueShare)} US share, past losses capped at {pct(ASSUMPTIONS.tax.nolLimit)} of income, research done abroad amortized over {ASSUMPTIONS.tax.foreignResearchYears} years. VAT and sales tax are added to the price and passed on.</>,
          <>Proposition : une société du Delaware vend ; une filiale française emploie l’équipe et lui facture ses coûts + {pct(ASSUMPTIONS.tax.markup)}, l’impôt français sur les sociétés ({pct(ASSUMPTIONS.tax.franceRate)}) portant donc sur cette marge. Charges patronales : {pct(ASSUMPTIONS.tax.employerCharges)} du brut. Le statut JEI exonère ~{pct(ASSUMPTIONS.tax.jeiRate)} des salaires R&D, avec un plafond de 240 300 € par an ; le CIR vaut {pct(ASSUMPTIONS.tax.cirRate)} du coût du personnel R&D + {pct(ASSUMPTIONS.tax.cirOverhead)}, remboursé l’année suivante. États-Unis : {pct(ASSUMPTIONS.tax.federalRate)} au niveau fédéral, ~{pct(ASSUMPTIONS.tax.stateRate)} pour les États sur les {pct(ASSUMPTIONS.tax.usRevenueShare)} de ventes américaines, pertes passées plafonnées à {pct(ASSUMPTIONS.tax.nolLimit)} du bénéfice, recherche menée à l’étranger amortie sur {ASSUMPTIONS.tax.foreignResearchYears} ans. TVA et sales tax s’ajoutent au prix et sont reversées.</>)}</Source>
      </>
    ),
  },
  {
    id: "balance", chapter: "financials",
    render: ({ t }) => (
      <>
        <Title wide>{t("Balance sheet: no debt, and customers' prepayments fund growth.", "Bilan : aucune dette financière, et les paiements d’avance des clients financent la croissance.")}</Title>
        <Statement rows={BALANCE_ROWS} />
        <Source>{t("Year-end. Monthly plans are paid upfront and enterprise pays yearly upfront, so deferred revenue grows with enterprise. France refunds each year's research credit the year after; VAT and sales tax are remitted quarterly. Enterprise invoices are paid within a month; suppliers are paid within a month.", "En fin d’année. Les forfaits mensuels sont payés d’avance et les entreprises paient l’année d’avance : les produits constatés d’avance augmentent donc avec elles. La France rembourse chaque crédit d’impôt recherche l’année suivante ; TVA et sales tax sont reversées chaque trimestre. Les factures des entreprises sont réglées sous un mois, celles des fournisseurs aussi.")}</Source>
      </>
    ),
  },
  {
    id: "cash", chapter: "financials",
    render: ({ t, money }) => (
      <>
        <Title wide>{t("Cash flow: operations bring in cash every year, in all four cases.", "Flux de trésorerie : l’exploitation dégage du cash chaque année, dans les quatre scénarios.")}</Title>
        <Statement rows={CASH_ROWS} />
        <div className={s.callouts}>
          <p>{t(<><strong>{money(lowestCash.cash)}</strong> is the lowest year-end cash of the four cases ({t(...lowestCash.name)}, {lowestCash.year}).</>,
            <><strong>{money(lowestCash.cash)}</strong> est la trésorerie de fin d’année la plus basse des quatre scénarios ({t(...lowestCash.name)}, {lowestCash.year}).</>)}</p>
          <p>{t("A later round would fund Carbon's own infrastructure, gateway and models, which are not in these numbers.", "Un tour ultérieur financerait l’infrastructure, la passerelle et les modèles de Carbon, absents de ces chiffres.")}</p>
        </div>
      </>
    ),
  },
  {
    id: "cap-table", chapter: "financials",
    render: ({ t, pct }) => (
      <>
        <Title wide>{t(<>Cap table: the founding team owns a holding; employees and investors own shares in Carbon itself. <Tag /></>,
          <>Table de capitalisation : l’équipe fondatrice détient une holding ; salariés et investisseurs détiennent des actions de Carbon même. <Tag /></>)}</Title>
        <div className={s.grid2}>
          <div>
            <p className={s.cardTitle}>{t("The holding", "La holding")}</p>
            <table className={s.table}>
              <thead><tr><th>{t("Holder", "Détenteur")}</th><th>{t("Of the holding", "De la holding")}</th><th>{t("Of Carbon, through it", "De Carbon, à travers elle")}</th></tr></thead>
              <tbody>
                {CAP_TABLE.holding.map((row) => (
                  <tr key={row.holder[0]}>
                    <th scope="row">{t(...row.holder)}</th>
                    <td>{pct(row.share)}</td>
                    <td>{pct(row.share * CAP_TABLE.company.holding, 1)}</td>
                  </tr>
                ))}
                <tr data-strong><th scope="row">Total</th><td>{pct(1)}</td><td>{pct(CAP_TABLE.company.holding, 1)}</td></tr>
              </tbody>
            </table>
          </div>
          <div>
            <p className={s.cardTitle}>{t("Carbon, the operating company", "Carbon, la société opérationnelle")}</p>
            <table className={s.table}>
              <thead><tr><th>{t("Holder", "Détenteur")}</th><th>{t("Of Carbon", "De Carbon")}</th></tr></thead>
              <tbody>
                <tr><th scope="row">{t("The holding", "La holding")}</th><td>{pct(CAP_TABLE.company.holding)}</td></tr>
                <tr><th scope="row">{t("Employees, option pool", "Salariés, pool d’options")}</th><td>{pct(CAP_TABLE.company.employees)}</td></tr>
                <tr><th scope="row">{t("Investors, from the first round", "Investisseurs, dès le premier tour")}</th><td>—</td></tr>
                <tr data-strong><th scope="row">Total</th><td>{pct(1)}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        <div className={s.callouts}>
          <p>{t("Investors and employees hold shares in Carbon, never in the holding.", "Investisseurs et salariés détiennent des actions de Carbon, jamais de la holding.")}</p>
          <p>{t("New shares for investors dilute the holding and the option pool, on that round's terms. The split inside the holding stays the same.", "Les nouvelles actions des investisseurs diluent la holding et le pool d’options, aux conditions du tour. La répartition dans la holding ne change pas.")}</p>
        </div>
      </>
    ),
  },
  {
    id: "bootstrap", chapter: "bootstrap",
    render: (copy) => {
      const { t, money, short, usd, count, pct } = copy;
      return (
      <>
        <Title wide>{t(<>Bootstrap: start 2027 with {usd(BOOTSTRAP.openingCash)}, raise nothing, and pay founders after {short(BOOTSTRAP.salaryArr)} ARR. <Tag kind="assumption" /></>,
          <>Bootstrap : démarrer 2027 avec {usd(BOOTSTRAP.openingCash)}, ne rien lever et payer les fondateurs après {short(BOOTSTRAP.salaryArr)} d’ARR. <Tag kind="assumption" /></>)}</Title>
        <div className={s.split}>
          <div>
            <p className={s.cardTitle}>{t("Cash at month-end, 2027", "Trésorerie en fin de mois, 2027")}</p>
            <BootstrapCash />
          </div>
          <table className={s.table} data-compact>
            <thead><tr><th />{BOOTSTRAP_CASES.map((c) => <th key={c.id}>{t(...c.name)}</th>)}</tr></thead>
            <tbody>
              {([
                [t("ARR, end of 2027", "ARR, fin 2027"), (c) => money(c.results[0].arr)],
                [t(`Passes ${short(BOOTSTRAP.salaryArr)} ARR`, `Dépasse ${short(BOOTSTRAP.salaryArr)} d’ARR`), (c) => firstMonth(copy, c, (m) => m.arr >= BOOTSTRAP.salaryArr)],
                [t("Founders' first salary", "Premier salaire des fondateurs"), (c) => firstMonth(copy, c, (m) => m.paid > 0)],
                [t("First hire", "Première embauche"), (c) => firstMonth(copy, c, (m) => m.headcount > BOOTSTRAP.founders)],
                [t("Team, end of 2028", "Équipe, fin 2028"), (c) => count(c.results[1].headcount)],
                [t("Team, end of 2029", "Équipe, fin 2029"), (c) => count(c.results[2].headcount)],
                [t("ARR, end of 2029", "ARR, fin 2029"), (c) => money(c.results[2].arr)],
              ] as [string, (c: BootstrapCase) => string][]).map(([label, get]) => (
                <tr key={label}><th scope="row">{label}</th>{BOOTSTRAP_CASES.map((c) => <td key={c.id}>{get(c)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className={s.callouts}>
          <p>{t(<><strong>{usd(bootLowestCash)}</strong> is the lowest month-end cash, the same in all three cases: March 2027, just before paid plans start.</>,
            <><strong>{usd(bootLowestCash)}</strong> au plus bas, fin mars 2027, dans les trois scénarios.</>)}</p>
          <p>{t(<><strong>{BOOTSTRAP_RUNWAY} months</strong> is how long {usd(BOOTSTRAP.openingCash)} lasts with no revenue, so paid plans have to be live by April.</>,
            <><strong>{BOOTSTRAP_RUNWAY} mois</strong> couverts par {usd(BOOTSTRAP.openingCash)} sans revenu : forfaits payants requis en avril.</>)}</p>
        </div>
        <Source>{t(<>Assumptions: {pct(BOOTSTRAP.growth)} of the main plan&apos;s customers in the same case; paid plans from April 2027, enterprise from July. Until salaries start, two founders spend {usd(BOOTSTRAP.lean.aiPlan)} each a month on AI plans, {usd(ASSUMPTIONS.workspacePerUser)} each on Google Workspace and {usd(BOOTSTRAP.lean.admin)} on company admin. After that, marketing takes {pct(BOOTSTRAP.marketingShare)} of revenue, and each hire waits for {short(ASSUMPTIONS.arrPerHead)} of ARR per person and {BOOTSTRAP.reserveMonths} months of costs in the bank, up to {pct(BOOTSTRAP.teamShare)} of the main plan&apos;s team.</>,
          <>Hypothèses : {pct(BOOTSTRAP.growth)} des clients du plan principal dans le même scénario ; forfaits payants dès avril 2027, entreprises dès juillet. Avant les salaires, les dépenses mensuelles sont de {usd(BOOTSTRAP.lean.aiPlan)} d’abonnements IA et {usd(ASSUMPTIONS.workspacePerUser)} de Google Workspace pour chacun des deux fondateurs, et {usd(BOOTSTRAP.lean.admin)} de frais administratifs. Ensuite, le marketing prend {pct(BOOTSTRAP.marketingShare)} du chiffre d’affaires, et chaque embauche attend {short(ASSUMPTIONS.arrPerHead)} d’ARR par personne et {BOOTSTRAP.reserveMonths} mois de coûts en banque, jusqu’à {pct(BOOTSTRAP.teamShare)} de l’équipe du plan principal.</>)}</Source>
      </>
      );
    },
  },
  {
    id: "bootstrap-charts", chapter: "bootstrap",
    render: ({ t, money }) => (
      <>
        <Title wide>{t(<>Bootstrap, side by side: {money(bootLow.results[2].revenue)} to {money(bootHigh.results[2].revenue)} of revenue in 2029, with no outside money.</>,
          <>Bootstrap, côte à côte : de {money(bootLow.results[2].revenue)} à {money(bootHigh.results[2].revenue)} de chiffre d’affaires en 2029, sans argent extérieur.</>)}</Title>
        <div className={s.lineGrid}>
          {([
            [t("Revenue", "Chiffre d’affaires"), (r) => r.revenue],
            [t("Total costs, before research credit", "Coûts totaux, avant crédit d’impôt recherche"), (r) => r.cogs + r.fees + r.opex + r.cir],
            [t("Net income", "Résultat net"), (r) => r.netIncome],
            [t("Cash, year-end", "Trésorerie en fin d’année"), (r) => r.cash],
          ] as [string, (r: YearResult) => number][]).map(([title, get]) => (
            <ScenarioLines key={title} title={title} get={get} min={5e4} max={1e8} ticks={[1e5, 1e6, 1e7]} cases={BOOTSTRAP_CASES} />
          ))}
        </div>
        <Source>{t("Log scale: each gridline is ten times the one below. The four charts share one scale.", "Échelle logarithmique : chaque ligne vaut dix fois celle du dessous. Les quatre graphiques partagent la même échelle.")}</Source>
      </>
    ),
  },
  {
    id: "bootstrap-compare", chapter: "bootstrap",
    render: ({ t, money, count, pct }) => (
      <>
        <Title wide>{t("Bootstrap against the main plan: half the size in 2029, and still profitable every year.", "Bootstrap face au plan principal : moitié moins grand en 2029, et toujours bénéficiaire chaque année.")}</Title>
        <table className={s.table}>
          <thead>
            <tr><th>2029</th>{BOOTSTRAP_CASES.flatMap((c) => [<th key={`${c.id}main`}>{t(...c.name)}, {t("main plan", "plan principal")}</th>, <th key={`${c.id}boot`}>{t(...c.name)}, bootstrap</th>])}</tr>
          </thead>
          <tbody>
            {([
              [t("ARR, year-end", "ARR en fin d’année"), (r) => money(r.arr)],
              [t("Revenue", "Chiffre d’affaires"), (r) => money(r.revenue)],
              [t("Total costs, before research credit", "Coûts totaux, avant crédit d’impôt recherche"), (r) => money(r.cogs + r.fees + r.opex + r.cir)],
              [t("Net income", "Résultat net"), (r) => money(r.netIncome)],
              [t("Net margin", "Marge nette"), (r) => pct(r.netIncome / r.revenue)],
              [t("Cash, year-end", "Trésorerie en fin d’année"), (r) => money(r.cash)],
              [t("Team, year-end", "Équipe en fin d’année"), (r) => count(r.headcount)],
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
        <Source>{t(<>Half the ARR is an assumption, not a result: bootstrapping leaves less for marketing and a smaller team, so each case gets {pct(BOOTSTRAP.growth)} of the main plan&apos;s customers. Prices and gross margins on machines are the same.</>,
          <>La moitié de l’ARR est une hypothèse, pas un résultat : le bootstrap laisse moins de marketing et une équipe plus petite, donc chaque scénario reçoit {pct(BOOTSTRAP.growth)} des clients du plan principal. Prix et marges brutes sur les machines ne changent pas.</>)}</Source>
      </>
    ),
  },
  {
    id: "bootstrap-pnl", chapter: "bootstrap",
    render: ({ t }) => (
      <>
        <Title wide>{t("Bootstrap P&L: profitable from the first year, because nobody is paid before the revenue is there.", "Compte de résultat en bootstrap : bénéficiaire dès la première année, car personne n’est payé avant l’arrivée des revenus.")}</Title>
        <Statement rows={PNL_ROWS} cases={BOOTSTRAP_CASES} />
      </>
    ),
  },
  {
    id: "bootstrap-costs", chapter: "bootstrap",
    render: ({ t, short }) => (
      <>
        <Title wide>{t(<>Bootstrap costs: machines and AI credits first, salaries once ARR passes {short(BOOTSTRAP.salaryArr)}.</>,
          <>Coûts en bootstrap : d’abord les machines et les crédits IA, les salaires une fois {short(BOOTSTRAP.salaryArr)} d’ARR dépassés.</>)}</Title>
        <Statement rows={COST_ROWS} cases={BOOTSTRAP_CASES} />
        <Source>{t("Same prices as the main plan. Neon and Cloudflare stay on their free tiers plus usage until salaries start. Tools then follow the main plan's rates per person, with none of its yearly growth.", "Mêmes prix que le plan principal. Neon et Cloudflare restent sur leur offre gratuite plus l’usage jusqu’aux premiers salaires. Les outils suivent ensuite les tarifs par personne du plan principal, sans sa croissance annuelle.")}</Source>
      </>
    ),
  },
  {
    id: "bootstrap-taxes", chapter: "bootstrap",
    render: ({ t }) => (
      <>
        <Title wide>{t("Bootstrap taxes: early profit is taxed from 2027, with little payroll to earn French credits.", "Impôts en bootstrap : les premiers bénéfices sont taxés dès 2027, avec peu de salaires pour ouvrir droit aux crédits français.")}</Title>
        <Statement rows={TAX_ROWS} cases={BOOTSTRAP_CASES} />
        <Source>{t("Same company structure, rates and credits as the main plan. Unpaid founders earn no JEI relief and no research credit, since both are counted on salaries.", "Même structure, mêmes taux et mêmes crédits que le plan principal. Des fondateurs non payés n’ouvrent droit ni à l’exonération JEI ni au crédit d’impôt recherche, tous deux calculés sur les salaires.")}</Source>
      </>
    ),
  },
  {
    id: "bootstrap-balance", chapter: "bootstrap",
    render: ({ t, usd }) => (
      <>
        <Title wide>{t(<>Bootstrap balance sheet: {usd(BOOTSTRAP.openingCash)} of capital, no debt, and the rest is profit kept in the company.</>,
          <>Bilan en bootstrap : {usd(BOOTSTRAP.openingCash)} de capital, aucune dette financière, et le reste est du bénéfice gardé dans l’entreprise.</>)}</Title>
        <Statement rows={BALANCE_ROWS} cases={BOOTSTRAP_CASES} />
        <Source>{t("Year-end, with the same payment terms as the main plan. No dividends are paid.", "En fin d’année, avec les mêmes délais de paiement que le plan principal. Aucun dividende n’est versé.")}</Source>
      </>
    ),
  },
  {
    id: "bootstrap-cash", chapter: "bootstrap",
    render: ({ t }) => (
      <>
        <Title wide>{t("Bootstrap cash flow: nothing raised, and customers fund every hire.", "Flux de trésorerie en bootstrap : rien n’est levé, et les clients financent chaque embauche.")}</Title>
        <Statement rows={CASH_ROWS} cases={BOOTSTRAP_CASES} />
      </>
    ),
  },
  {
    id: "contact", chapter: "contact",
    render: ({ t }) => (
      <div className={s.cover}>
        <div className={s.coverText}>
          <h1 className={s.coverTitle}>{t("Let's talk.", "Parlons-en.")}</h1>
          <dl className={s.contact}>
            {[
              [t("Founder", "Fondateur"), "Matthieu Duchatellier", null],
              [t("Website", "Site web"), "matthieu.pm", "https://matthieu.pm"],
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
