/// The deck's financial model. Subscribers, plan mix and enterprise accounts are
/// the year-end figures of the December 2026 ADE market research (reports/ADE
/// market research TAM SAM SOM.md); plan prices were raised after it, so revenue
/// and margins are worked out here. Every cost, the cap table and the deal are
/// proposals made for the deck and are marked as such on the slides. Change a
/// number here and every slide that reads it follows.

import type { Text } from "./copy";

export const YEARS = [2027, 2028, 2029] as const;
export type ScenarioId = "low" | "mid" | "high" | "goal";

type Offer = {
  price: number;
  minutes: number;
  /// AI credits at face value.
  credits: number;
  /// What Carbon Brain costs Carbon a month with its document limit full.
  brain: number;
};

/// Carbon's cloud plans. Documents and Brain costs are proposals from
/// `apps/desktop/BRAIN-STORIES.md`.
export const PLANS = [
  { name: "Plus", price: 19, minutes: 10_000, credits: 5, documents: 50_000, brain: 3 },
  { name: "Pro", price: 100, minutes: 65_000, credits: 20, documents: 500_000, brain: 17 },
  { name: "Max", price: 200, minutes: 150_000, credits: 50, documents: 1_000_000, brain: 35 },
] as const;

/// The goal's average enterprise account. Its Brain is assumed to cost what Max's does.
export const ENTERPRISE: Offer = { price: 1_000, minutes: 1_500_000, credits: 1_000, brain: 35 };

/// What a weighted machine minute and a dollar of AI credits cost Carbon.
const UNIT_COST = { minute: 0.0003, credit: 0.1 };

type CostShare = Record<"machines" | "credits" | "brain", number>;

/// What an offer costs Carbon, as shares of its price, with this much of its
/// minutes used and its credits and documents fully used.
function costShare(o: Offer, used: number): CostShare {
  return { machines: (o.minutes * used * UNIT_COST.minute) / o.price, credits: (o.credits * UNIT_COST.credit) / o.price, brain: o.brain / o.price };
}

const total = (c: CostShare) => c.machines + c.credits + c.brain;

/// The research's planning range for machine minutes used; the forecasts sit in the middle.
const USED = [0.75, 0.85] as const;
const PLANNED_USE = (USED[0] + USED[1]) / 2;

/// Gross margin at 75% and at 85% of minutes used.
export const marginRange = (o: Offer) => USED.map((used) => 1 - total(costShare(o, used)));

/// Share of subscribers on Plus, Pro and Max.
type Mix = readonly [number, number, number];

/// Average monthly price a subscriber pays.
const averagePrice = (mix: Mix) => PLANS.reduce((sum, p, i) => sum + mix[i] * p.price, 0);

function blendedCostShare(mix: Mix): CostShare {
  const price = averagePrice(mix);
  const blend = (key: keyof CostShare) =>
    PLANS.reduce((sum, p, i) => sum + mix[i] * p.price * costShare(p, PLANNED_USE)[key], 0) / price;
  return { machines: blend("machines"), credits: blend("credits"), brain: blend("brain") };
}

type YearInput = {
  /// Year-end self-serve subscribers, their plan mix, average price and ARR.
  subs: number;
  mix: Mix;
  arpu: number;
  ssArr: number;
  ssCost: CostShare;
  /// Year-end enterprise accounts and their ARR. Enterprise starts mid 2027.
  accts: number;
  entArr: number;
};

const yearEnd = (subs: number, mix: Mix, accts: number, entArr: number): YearInput =>
  ({ subs, mix, arpu: averagePrice(mix), ssArr: subs * averagePrice(mix) * 12, ssCost: blendedCostShare(mix), accts, entArr });

export type Scenario = {
  id: ScenarioId;
  name: Text;
  entPrice: number;
  entMinutes: number;
  /// Yearly growth of tools and infrastructure (AI plans, Workspace, other
  /// software, Ramp, Neon, Cloudflare) after their 2027 figure.
  toolsGrowth: number;
  /// Marketing spend as a share of revenue, on top of the fixed base.
  marketingShare: number;
  /// Most R&D and marketing may grow in a year after 2027; past it, fewer
  /// engineers are hired.
  spendCap: number;
  /// A year-end team set by hand, which no rule scales back; marketing alone
  /// gives way to keep the year profitable.
  team?: readonly [number, number, number];
  years: readonly [YearInput, YearInput, YearInput];
};

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "low", marketingShare: 0.1, spendCap: Infinity, toolsGrowth: 3, name: ["Low", "Bas"], entPrice: 500, entMinutes: 650_000,
    years: [
      yearEnd(2_515, [0.7, 0.23, 0.07], 5, 27_070),
      yearEnd(5_852, [0.7, 0.23, 0.07], 30, 177_077),
      yearEnd(12_763, [0.7, 0.23, 0.07], 131, 783_810),
    ],
  },
  {
    id: "mid", team: [10, 38, 90], marketingShare: 0.2, spendCap: 2, toolsGrowth: 2, name: ["Medium", "Moyen"], entPrice: 800, entMinutes: 1_000_000,
    years: [
      yearEnd(5_869, [0.65, 0.27, 0.08], 12, 115_827),
      yearEnd(15_674, [0.6, 0.3, 0.1], 91, 872_051),
      yearEnd(44_671, [0.55, 0.32, 0.13], 520, 4_992_003),
    ],
  },
  {
    id: "high", team: [10, 50, 120], marketingShare: 0.2, spendCap: 2, toolsGrowth: 2, name: ["High", "Haut"], entPrice: 1_500, entMinutes: 2_500_000,
    years: [
      yearEnd(12_576, [0.5, 0.34, 0.16], 30, 531_452),
      yearEnd(37_618, [0.45, 0.35, 0.2], 277, 4_993_772),
      yearEnd(163_369, [0.4, 0.36, 0.24], 2_815, 50_669_476),
    ],
  },
  {
    id: "goal", team: [10, 25, 60], marketingShare: 0.2, spendCap: 2, toolsGrowth: 2, name: ["Goal", "Objectif"], entPrice: 1_000, entMinutes: 1_500_000,
    years: [
      yearEnd(6_752, [0.6, 0.3, 0.1], 12, 145_000),
      yearEnd(16_544, [0.55, 0.32, 0.13], 109, 1_305_000),
      yearEnd(67_130, [0.5, 0.34, 0.16], 906, 10_875_000),
    ],
  },
];

/// An enterprise account's credits match its price.
const enterpriseCostShare = (s: Scenario) =>
  costShare({ price: s.entPrice, minutes: s.entMinutes, credits: s.entPrice, brain: ENTERPRISE.brain }, PLANNED_USE);

/// Machines, AI credits and Carbon Brain for a period's revenue.
function serviceCosts(s: Scenario, y: YearInput, ssRevenue: number, entRevenue: number): CostShare {
  const ent = enterpriseCostShare(s);
  const cost = (key: keyof CostShare) => ssRevenue * y.ssCost[key] + entRevenue * ent[key];
  return { machines: cost("machines"), credits: cost("credits"), brain: cost("brain") };
}

/// Enterprise's share of year-end ARR.
export const enterpriseShare = (y: YearInput) => y.entArr / (y.ssArr + y.entArr);

/// Cost and funding assumptions: proposals, not commitments.
export const ASSUMPTIONS = {
  openingCash: 20_000,
  /// Outside money the plan assumes in 2027.
  financing: 2_000_000,
  /// Card and tax-handling fees on every dollar billed.
  paymentFees: 0.03,
  /// Fully loaded yearly cost per person, a team based in France: gross salary
  /// plus employer charges.
  costPerHead: 110_000,
  /// The team grows with ARR at this revenue per person, never below the floor,
  /// and never faster than 2x in 2028 and 3x in 2029, so hiring lags revenue.
  arrPerHead: 300_000,
  headcountFloor: [5, 8, 10] as const,
  headcountGrowth: [Infinity, 2, 3] as const,
  startHeadcount: 1,
  /// How the non-engineers' payroll splits between sales and marketing and G&A.
  nonEngineerSplit: { sm: 0.625, ga: 0.375 },
  marketingFixed: 120_000,
  /// Share of the team that are software engineers, before any R&D cap.
  engineerShare: 0.6,
  /// Monthly AI plans per person: Claude, Codex and Gemini at $200 each for an
  /// engineer; Claude and Codex at $100 each for everyone else.
  aiPlans: { engineer: 600, other: 200 },
  /// Google Workspace, per user a month, for everyone.
  workspacePerUser: 20,
  /// GitHub, Linear, Figma and the like, per person a year.
  otherSoftwarePerHead: 1_560,
  /// Ramp Plus, per user a month; Ramp's platform fee is unpublished.
  rampPerUser: 15,
  /// Neon Postgres and Cloudflare: a yearly base (always-on primary, Workers Paid,
  /// zones, R2) plus a monthly cost per user. An enterprise account counts as 20.
  neon: { fixed: 4_000, perUser: 0.25 },
  cloudflare: { fixed: 1_200, perUser: 0.1 },
  enterpriseSeats: 20,
  gaFixed: 40_000,
  gaPerHead: 4_000,
  /// A Delaware parent sells; a French subsidiary employs the whole team and bills
  /// the parent its costs plus a markup.
  tax: {
    eurUsd: 1.15,
    /// Employer charges on a French executive's gross salary.
    employerCharges: 0.42,
    /// JEI exempts employer health, pension and family charges on R&D staff:
    /// ~25% of gross at these salaries, capped at 5 PASS (€240,300 in 2026) a year.
    jeiRate: 0.25,
    jeiCapEur: 240_300,
    /// CIR: 30% of R&D staff cost plus a flat 40% of it for running costs,
    /// refunded the year after, as a small company's is.
    cirRate: 0.3,
    cirOverhead: 0.4,
    /// The subsidiary's markup on its costs, taxed in France at 25%.
    markup: 0.08,
    franceRate: 0.25,
    /// US federal 21%; past losses offset at most 80% of a year's income.
    federalRate: 0.21,
    nolLimit: 0.8,
    /// What the parent pays for research done in France is foreign research,
    /// amortized over 15 years from mid-year: year one deducts 1/30.
    foreignResearchYears: 15,
    /// State tax on the US share of income, apportioned by sales.
    usRevenueShare: 0.45,
    stateRate: 0.05,
    /// Delaware franchise tax, assumed-par-value method: ~$400 per $1M of assets.
    delawarePerMillion: 400,
    delawareMin: 400,
    delawareMax: 200_000,
    /// VAT and sales tax are added on top of the price and passed on, so they move
    /// cash, not profit. On self-serve: Europe is 30% of revenue, half of its
    /// buyers are consumers paying ~21% VAT (3.2%), and consumers in half the rest
    /// of the world pay ~10% (0.6%). On everything: the US is 45% of revenue, 40%
    /// of it in states taxing SaaS at ~6.5% (1.2%). Remitted quarterly.
    vatSelfServe: 0.038,
    salesTaxAll: 0.012,
  },
  /// Monthly plans are paid upfront; enterprise pays yearly upfront.
  /// Each is unearned for half its billing period on average.
  deferredSelfServe: 1 / 24,
  deferredEnterprise: 0.5,
  receivableMonths: 1,
  payableMonths: 1,
  /// Net margin every year must reach; hiring and marketing give way to keep it.
  minNetMargin: 0.02,
  /// Cash the model keeps at every year-end; a shortfall is the next round.
  minCash: 1_000_000,
  /// Monthly churn, for lifetime value only.
  churn: { selfServe: 0.04, enterprise: 0.015 },
} as const;

export type YearResult = {
  year: number;
  arr: number;
  revenue: number;
  ssRevenue: number;
  entRevenue: number;
  /// The VM provider, AI credits, Carbon Brain, Neon and Cloudflare together.
  cogs: number;
  machines: number;
  credits: number;
  brain: number;
  neon: number;
  cloudflare: number;
  fees: number;
  grossProfit: number;
  grossMargin: number;
  headcount: number;
  avgHeadcount: number;
  /// Salaries plus employer charges, after JEI relief.
  payroll: number;
  salaries: number;
  employerCharges: number;
  jei: number;
  /// Research tax credit earned this year, netted off R&D.
  cir: number;
  workspace: number;
  delaware: number;
  frenchTax: number;
  federalTax: number;
  stateTax: number;
  vatCollected: number;
  aiPlans: number;
  otherSoftware: number;
  ramp: number;
  marketing: number;
  office: number;
  rnd: number;
  sm: number;
  ga: number;
  opex: number;
  ebitda: number;
  tax: number;
  netIncome: number;
  // Balance sheet, year-end.
  cash: number;
  receivables: number;
  cirDue: number;
  totalAssets: number;
  payables: number;
  deferred: number;
  vatOwed: number;
  totalLiabilities: number;
  paidIn: number;
  retained: number;
  totalEquity: number;
  // Cash flow.
  cfo: number;
  dWorkingCapital: number;
  cff: number;
  nextRound: number;
  netCash: number;
};

const A = ASSUMPTIONS;

/// Yearly AI plans for an average person, engineers and everyone else blended.
function aiPlanPerHead() {
  return 12 * (A.engineerShare * A.aiPlans.engineer + (1 - A.engineerShare) * A.aiPlans.other);
}

/// Monthly Neon and Cloudflare cost of one user, past the fixed base.
export const INFRA_PER_USER = A.neon.perUser + A.cloudflare.perUser;

type Carry = Record<"ssArr" | "entArr" | "subs" | "headcount" | "cash" | "receivables" | "cirDue" | "payables" | "deferred" | "vatOwed" | "paidIn" | "retained" | "nol" | "totalAssets" | "rndCost" | "marketing", number>;

const opening = (cash: number, headcount: number): Carry => ({ ssArr: 0, entArr: 0, subs: 0, headcount, cash, receivables: 0, cirDue: 0,
  payables: 0, deferred: 0, vatOwed: 0, paidIn: cash, retained: 0, nol: 0, totalAssets: cash, rndCost: 0, marketing: 0 });

/// What a year sold and spent, before tax and working capital.
type YearActivity = Record<"ssRevenue" | "entRevenue" | "machines" | "credits" | "brain" | "neon" | "cloudflare" | "engineers" | "others" | "headcount"
  | "aiPlans" | "workspace" | "otherSoftware" | "ramp" | "marketing" | "office", number> & {
  financing: number;
  /// Cash topped up to at year-end by a new round; none for a company that never raises.
  minCash?: number;
  /// Supplier costs of the last month, where the year is modeled month by month.
  lastMonthCosts?: number;
};

/// Delaware franchise tax, assessed on the assets of the year before.
const delawareTax = (assets: number) =>
  Math.min(A.tax.delawareMax, Math.max(A.tax.delawareMin, (assets / 1e6) * A.tax.delawarePerMillion));

/// Taxes, balance sheet and cash for one year of either branch.
function settle(i: number, y: YearInput, prev: Carry, foreignResearch: readonly number[], c: YearActivity) {
  const { ssRevenue, entRevenue, machines, credits, brain, neon, cloudflare, engineers, others, headcount,
    aiPlans, workspace, otherSoftware, ramp, marketing, office, financing } = c;
  const revenue = ssRevenue + entRevenue;
  const cogs = machines + credits + brain + neon + cloudflare;
  const fees = revenue * A.paymentFees;
  const grossProfit = revenue - cogs - fees;
  const arr = y.ssArr + y.entArr;
  const avgHeadcount = engineers + others;
  const rndCost = engineers * A.costPerHead + aiPlans + otherSoftware;
  const T = A.tax;
  const salaries = (avgHeadcount * A.costPerHead) / (1 + T.employerCharges);
  const employerCharges = salaries * T.employerCharges;
  const rndSalaries = (engineers * A.costPerHead) / (1 + T.employerCharges);
  const jei = Math.min(rndSalaries * T.jeiRate, T.jeiCapEur * T.eurUsd);
  const payroll = salaries + employerCharges - jei;
  const cir = T.cirRate * (1 + T.cirOverhead) * (rndSalaries * (1 + T.employerCharges) - jei);
  const delaware = delawareTax(prev.totalAssets);
  const othersPayroll = others * A.costPerHead;
  const rndGross = rndCost - jei;
  const rnd = rndGross - cir;
  const sm = othersPayroll * A.nonEngineerSplit.sm + marketing;
  const ga = othersPayroll * A.nonEngineerSplit.ga + office + ramp + workspace + delaware;
  const opex = rnd + sm + ga;
  const ebitda = grossProfit - opex;

  // The subsidiary bills its costs plus the markup; only the markup is French profit.
  const subCosts = payroll + aiPlans + workspace + otherSoftware + ramp + office;
  const frenchTax = subCosts * T.markup * T.franceRate;
  const fee = subCosts * (1 + T.markup);
  const researchShare = rndGross / subCosts;
  const research = [...foreignResearch, fee * researchShare];
  const amortization = research.reduce(
    (sum, amount, v) => sum + amount / (v === i ? 2 * T.foreignResearchYears : T.foreignResearchYears), 0);
  const usIncome = revenue - cogs - fees - marketing - delaware - fee * (1 - researchShare) - amortization;
  const nolUsed = Math.min(prev.nol, T.nolLimit * Math.max(0, usIncome));
  const usBase = Math.max(0, usIncome) - nolUsed;
  const stateTax = usBase * T.usRevenueShare * T.stateRate;
  const federalTax = (usBase - stateTax) * T.federalRate;
  const nol = prev.nol - nolUsed + Math.max(0, -usIncome);
  const tax = frenchTax + federalTax + stateTax;
  const netIncome = ebitda - tax;

  const vatCollected = ssRevenue * T.vatSelfServe + revenue * T.salesTaxAll;
  const vatOwed = (y.ssArr * T.vatSelfServe + arr * T.salesTaxAll) / 4;
  const cirDue = cir;
  const receivables = (y.entArr / 12) * A.receivableMonths;
  const payables = (c.lastMonthCosts ?? (cogs + fees + opex + cir - payroll) / 12) * A.payableMonths;
  const deferred = y.ssArr * A.deferredSelfServe + y.entArr * A.deferredEnterprise;
  const dWorkingCapital = (deferred - prev.deferred) + (payables - prev.payables) + (vatOwed - prev.vatOwed)
    - (receivables - prev.receivables) - (cirDue - prev.cirDue);
  const cfo = netIncome + dWorkingCapital;

  const before = prev.cash + cfo + financing;
  const minCash = c.minCash ?? -Infinity;
  const nextRound = before < minCash ? Math.ceil((minCash - before) / 500_000) * 500_000 : 0;
  const cff = financing + nextRound;
  const cash = prev.cash + cfo + cff;

  const paidIn = prev.paidIn + cff;
  const retained = prev.retained + netIncome;
  const totalAssets = cash + receivables + cirDue;
  const totalLiabilities = payables + deferred + vatOwed;

  const carry: Carry = { ssArr: y.ssArr, entArr: y.entArr, subs: y.subs, headcount, cash, receivables, cirDue, payables, deferred, vatOwed,
    paidIn, retained, nol, totalAssets, rndCost, marketing };
  const result: YearResult = {
    year: YEARS[i], arr, revenue, ssRevenue, entRevenue, cogs, machines, credits, brain, neon, cloudflare, fees,
    grossProfit, grossMargin: grossProfit / revenue, headcount, avgHeadcount,
    payroll, salaries, employerCharges, jei, cir, workspace, delaware, frenchTax, federalTax, stateTax, vatCollected,
    aiPlans, otherSoftware, ramp, marketing, office, rnd, sm, ga, opex, ebitda, tax, netIncome,
    cash, receivables, cirDue, totalAssets, payables, deferred, vatOwed, totalLiabilities, paidIn, retained,
    totalEquity: paidIn + retained, cfo, dWorkingCapital, cff, nextRound, netCash: cfo + cff,
  };
  return { result, carry, research };
}


/// Runs one scenario's three years. Revenue is the mean of opening and closing
/// ARR (linear growth), except enterprise in 2027, which opens mid-year.
export function run(s: Scenario): YearResult[] {
  let prev = opening(A.openingCash, A.startHeadcount);
  const foreignResearch: number[] = [];
  let prevTools = { aiPlans: 0, workspace: 0, otherSoftware: 0, ramp: 0, neon: 0, cloudflare: 0 };
  return s.years.map((y, i) => {
    const ssRevenue = (prev.ssArr + y.ssArr) / 2;
    const entRevenue = i === 0 ? y.entArr / 4 : (prev.entArr + y.entArr) / 2;
    const revenue = ssRevenue + entRevenue;
    const service = serviceCosts(s, y, ssRevenue, entRevenue);
    // Users ramp like revenue: linear through the year, enterprise from mid 2027.
    const userMonths = 12 * ((prev.subs + y.subs) / 2 + (i === 0 ? y.accts / 4 : (y.accts + s.years[i - 1].accts) / 2) * A.enterpriseSeats);
    const neon = i === 0 ? A.neon.fixed + userMonths * A.neon.perUser : prevTools.neon * s.toolsGrowth;
    const cloudflare = i === 0 ? A.cloudflare.fixed + userMonths * A.cloudflare.perUser : prevTools.cloudflare * s.toolsGrowth;
    const cogs = total(service) + neon + cloudflare;
    const fees = revenue * A.paymentFees;
    const grossProfit = revenue - cogs - fees;

    const year = (mkt: number, hire: number) => {
      const arr = y.ssArr + y.entArr;
      const byArr = Math.min(Math.ceil(arr / A.arrPerHead), prev.headcount * A.headcountGrowth[i]);
      // Hiring and marketing scale back, never firing anyone, until the year is profitable.
      const fullTeam = s.team ? s.team[i] : Math.max(A.headcountFloor[i], byArr);
      const plannedHeadcount = prev.headcount + hire * Math.max(0, fullTeam - prev.headcount);
      const plannedAvg = (prev.headcount + plannedHeadcount) / 2;

      // Tools are sized by the team in 2027, then grow at the scenario's fixed rate.
      const grow = (first: number, key: keyof typeof prevTools) => (i === 0 ? first : prevTools[key] * s.toolsGrowth);
      const aiPlans = grow(plannedAvg * aiPlanPerHead(), "aiPlans");
      const workspace = grow(plannedAvg * A.workspacePerUser * 12, "workspace");
      const otherSoftware = grow(plannedAvg * A.otherSoftwarePerHead, "otherSoftware");
      const ramp = grow(plannedAvg * A.rampPerUser * 12, "ramp");
      const tools = { aiPlans, workspace, otherSoftware, ramp, neon, cloudflare };

      // R&D past the cap comes out of engineering hires.
      const others = plannedAvg * (1 - A.engineerShare);
      let engineers = plannedAvg * A.engineerShare;
      const rndCap = i === 0 || s.team ? Infinity : prev.rndCost * s.spendCap;
      if (engineers * A.costPerHead + aiPlans + otherSoftware > rndCap) {
        engineers = Math.max(0, (rndCap - aiPlans - otherSoftware) / A.costPerHead);
      }
      const rndCost = engineers * A.costPerHead + aiPlans + otherSoftware;
      const avgHeadcount = engineers + others;
      const headcount = Math.floor(plannedHeadcount - 2 * (plannedAvg - avgHeadcount) + 1e-9);

      const marketingPlan = revenue * s.marketingShare + A.marketingFixed;
      const marketing = mkt * (i === 0 || s.spendCap === Infinity
        ? marketingPlan : Math.min(marketingPlan, Math.max(prev.marketing, A.marketingFixed) * s.spendCap));
      const settled = settle(i, y, prev, foreignResearch, {
        ssRevenue, entRevenue, ...service, engineers, others, headcount, ...tools, marketing,
        office: A.gaFixed + avgHeadcount * A.gaPerHead, financing: i === 0 ? A.financing : 0, minCash: A.minCash,
      });
      return { ...settled, tools };
    };
    const ok = (mkt: number, hire: number) => {
      const r = year(mkt, hire).result;
      return r.netIncome >= A.minNetMargin * r.revenue;
    };
    // The largest share of the plan that stays profitable: marketing gives way first, then hiring.
    const solve = (test: (f: number) => boolean) => {
      let lo = 0, hi = 1;
      for (let n = 0; n < 40; n++) { const mid = (lo + hi) / 2; if (test(mid)) lo = mid; else hi = mid; }
      return lo;
    };
    let mkt = 1, hire = 1;
    if (!ok(1, 1)) {
      mkt = solve((f) => ok(f, 1));
      if (!ok(mkt, 1) && !s.team) { mkt = 0; hire = solve((f) => ok(0, f)); }
    }
    const chosen = year(mkt, hire);
    prev = chosen.carry;
    prevTools = chosen.tools;
    foreignResearch.splice(0, foreignResearch.length, ...chosen.research);
    return chosen.result;
  });
}

export const RESULTS = Object.fromEntries(SCENARIOS.map((s) => [s.id, run(s)])) as Record<ScenarioId, YearResult[]>;

/// The bootstrap branch: the same company with $2,500 on 1 January 2027 and no
/// outside money, ever. Proposals, like the rest.
export const BOOTSTRAP = {
  openingCash: 2_500,
  founders: 2,
  /// Self-serve customers and enterprise accounts, as a share of the main plan's same case.
  growth: 0.5,
  /// Paid plans go live on 1 April 2027; enterprise in July, as in the main plan.
  launchMonth: 3,
  /// Founders draw their first salary the month after ARR passes this.
  salaryArr: 500_000,
  /// A hire waits until cash covers this many months of costs with that person on the team.
  reserveMonths: 3,
  /// The team never passes this share of the main plan's in the same case.
  teamShare: 0.5,
  /// Marketing starts with the salaries, as a share of revenue.
  marketingShare: 0.1,
  /// Until salaries start: one AI plan and one Workspace seat per founder, free
  /// tiers for the rest, and company admin, all per month.
  lean: { aiPlan: 200, admin: 150 },
} as const;

export type BootstrapId = "low" | "mid" | "high";
export type BootstrapMonth = { arr: number; cash: number; headcount: number; paid: number };
export type BootstrapCase = {
  id: BootstrapId;
  name: Text;
  years: readonly YearInput[];
  results: YearResult[];
  months: BootstrapMonth[];
};

/// Runs one bootstrap case month by month, since a yearly model cannot show
/// whether $2,500 ever runs out. Each December closes through settle(), so the
/// statements follow the main plan's rules.
function bootstrap(s: Scenario): BootstrapCase {
  const B = BOOTSTRAP, T = A.tax;
  const years = s.years.map((y): YearInput => ({
    ...y, subs: Math.round(y.subs * B.growth), ssArr: y.ssArr * B.growth, accts: Math.round(y.accts * B.growth), entArr: y.entArr * B.growth,
  }));
  const teams = RESULTS[s.id].map((r) => Math.max(B.founders, Math.floor(r.headcount * B.teamShare)));
  const months: BootstrapMonth[] = [];
  let research: readonly number[] = [];
  let prev = opening(B.openingCash, B.founders);
  let prevAccts = 0, hires = 0, salaried = false, arr = 0, cash: number = B.openingCash;

  const results = years.map((y, i) => {
    const sum = { ssRevenue: 0, entRevenue: 0, machines: 0, credits: 0, brain: 0, neon: 0, cloudflare: 0, engineers: 0, others: 0,
      aiPlans: 0, workspace: 0, otherSoftware: 0, ramp: 0, marketing: 0, office: 0 };
    let profit = 0, jeiToDate = 0, cirToDate = 0, supplierCosts = 0;
    /// Share of the year's growth done by the end of month k; both start late in 2027.
    const grown = (k: number, start: number) => Math.min(1, Math.max(0, (k + 1 - start) / (12 - start)));
    const between = (from: number, to: number, k: number, start: number) =>
      from + (to - from) * (i === 0 ? grown(k, start) : grown(k, 0));

    for (let k = 0; k < 12; k++) {
      const ssOpen = between(prev.ssArr, y.ssArr, k - 1, B.launchMonth), ssClose = between(prev.ssArr, y.ssArr, k, B.launchMonth);
      const entOpen = between(prev.entArr, y.entArr, k - 1, 6), entClose = between(prev.entArr, y.entArr, k, 6);
      const ssRevenue = (ssOpen + ssClose) / 24, entRevenue = (entOpen + entClose) / 24, revenue = ssRevenue + entRevenue;
      const service = serviceCosts(s, y, ssRevenue, entRevenue);
      const users = (between(prev.subs, y.subs, k - 1, B.launchMonth) + between(prev.subs, y.subs, k, B.launchMonth)) / 2
        + ((between(prevAccts, y.accts, k - 1, 6) + between(prevAccts, y.accts, k, 6)) / 2) * A.enterpriseSeats;

      const costs = (paid: number) => {
        const engineers = (paid * A.engineerShare) / 12, others = (paid * (1 - A.engineerShare)) / 12;
        const rndSalaries = (engineers * A.costPerHead) / (1 + T.employerCharges);
        const jei = Math.min(jeiToDate + rndSalaries * T.jeiRate, T.jeiCapEur * T.eurUsd) - jeiToDate;
        const tools = salaried
          ? { aiPlans: (paid * aiPlanPerHead()) / 12, workspace: paid * A.workspacePerUser, otherSoftware: (paid * A.otherSoftwarePerHead) / 12, ramp: paid * A.rampPerUser }
          : { aiPlans: B.founders * B.lean.aiPlan, workspace: B.founders * A.workspacePerUser, otherSoftware: 0, ramp: 0 };
        const line = {
          ssRevenue, entRevenue, ...service, engineers, others, ...tools,
          neon: users * A.neon.perUser + (salaried ? A.neon.fixed / 12 : 0),
          cloudflare: users * A.cloudflare.perUser + (salaried ? A.cloudflare.fixed / 12 : 0),
          marketing: salaried ? revenue * B.marketingShare : 0,
          office: salaried ? (A.gaFixed + paid * A.gaPerHead) / 12 : B.lean.admin,
        };
        const suppliers = total(service) + line.neon + line.cloudflare + line.aiPlans + line.workspace + line.otherSoftware
          + line.ramp + line.marketing + line.office + revenue * A.paymentFees + (k === 11 ? delawareTax(prev.totalAssets) : 0);
        const cir = T.cirRate * (1 + T.cirOverhead) * (engineers * A.costPerHead - jei);
        return { line, jei, cir, suppliers, payroll: (paid / 12) * A.costPerHead - jei };
      };

      if (arr >= B.salaryArr) salaried = true;
      const roomInTeam = (i === 0 ? B.founders : teams[i - 1]) + (teams[i] - (i === 0 ? B.founders : teams[i - 1])) * grown(k, 0);
      while (salaried && B.founders + hires + 1 <= Math.min(roomInTeam, arr / A.arrPerHead)) {
        const next = costs(B.founders + hires + 1);
        if (cash < B.reserveMonths * (next.suppliers + next.payroll)) break;
        hires++;
      }
      const paid = salaried ? B.founders + hires : 0;
      const month = costs(paid);
      for (const key of Object.keys(sum) as (keyof typeof sum)[]) sum[key] += month.line[key];
      jeiToDate += month.jei;
      cirToDate += month.cir;
      supplierCosts = month.suppliers;
      profit += revenue - month.suppliers - month.payroll + month.cir;
      arr = ssClose + entClose;

      // Cash is what the balance sheet leaves: last year's research credit arrives in June, tax is paid in December.
      const owed = supplierCosts * A.payableMonths + ssClose * A.deferredSelfServe + entClose * A.deferredEnterprise
        + (ssClose * T.vatSelfServe + arr * T.salesTaxAll) / 4;
      const due = (entClose / 12) * A.receivableMonths + cirToDate + (k < 5 ? prev.cirDue : 0);
      cash = prev.paidIn + prev.retained + profit + owed - due;
      months.push({ arr, cash, headcount: B.founders + hires, paid });
    }

    const settled = settle(i, y, prev, research, { ...sum, headcount: B.founders + hires, financing: 0, lastMonthCosts: supplierCosts });
    research = settled.research;
    prev = settled.carry;
    prevAccts = y.accts;
    cash = settled.result.cash;
    months[months.length - 1].cash = cash;
    return settled.result;
  });
  return { id: s.id as BootstrapId, name: s.name, years, results, months };
}

export const BOOTSTRAP_CASES = SCENARIOS.filter((s) => s.id !== "goal").map(bootstrap);

/// Months the opening $2,500 lasts if nobody ever subscribes.
export const BOOTSTRAP_RUNWAY = Math.floor(
  BOOTSTRAP.openingCash / (BOOTSTRAP.founders * (BOOTSTRAP.lean.aiPlan + A.workspacePerUser) + BOOTSTRAP.lean.admin));

/// Lifetime gross profit of one account: price × margin ÷ monthly churn.
export function lifetimeValue(price: number, margin: number, churn: number) {
  return (price * margin) / churn;
}

/// Two levels: the founding team owns the holding, and the holding owns Carbon
/// beside its employees and investors. Shares are fractions of each company.
export const CAP_TABLE: {
  holding: readonly { holder: Text; share: number }[];
  company: { holding: number; employees: number };
} = {
  holding: [
    { holder: ["Matthieu Duchatellier, founder", "Matthieu Duchatellier, fondateur"], share: 0.64 },
    { holder: ["Lucas Huang, founder", "Lucas Huang, fondateur"], share: 0.12 },
    { holder: ["Chief Technology Officer", "Direction technique (CTO)"], share: 0.15 },
    { holder: ["Founding Sales, Global", "Ventes monde, équipe fondatrice"], share: 0.05 },
    { holder: ["Founding Marketing, Global", "Marketing monde, équipe fondatrice"], share: 0.04 },
  ],
  company: { holding: 0.9, employees: 0.1 },
};
