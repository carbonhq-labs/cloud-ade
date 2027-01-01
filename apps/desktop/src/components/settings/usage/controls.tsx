import { displayLocale } from "@/lib/i18n";
import { SelectField } from "@/components/ui/select-field";
import { type Metric } from "./report";

export const labels = { minutes: "Machine minutes", usd: "Est. API value", tokens: "Tokens" };
export const date = (ms: number) => new Date(ms).toLocaleDateString(displayLocale("en-US"), { month: "short", day: "numeric",
  ...new Date(ms).getFullYear() !== new Date().getFullYear() && { year: "numeric" } });
export const month = (ms: number) => new Date(ms).toLocaleDateString(displayLocale("en-US"), { month: "short", year: "numeric" });
export const number = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export function format(metric: Metric, n: number, unknown = false) {
  if (metric === "tokens") return compact.format(n);
  if (metric === "minutes") return n > 0 && n < 0.1 ? "<0.1" : number(n);
  return !n ? unknown ? "—" : "$0" : (n < 0.01 ? "<$0.01" : dollars.format(n)) + (unknown ? "+" : "");
}

type Choice<T extends string> = { label: string; values: T[]; value: T; change: (value: T) => void };

export function Filter<T extends string>({ label, value, values, change }: Choice<T>) {
  return <SelectField variant="ghost" size="sm" label={label} value={value}
    options={values.map(v => ({ label: v, value: v }))} onChange={change} />;
}

export function Segments<T extends string>({ label, value, values, change }: Choice<T>) {
  return <div className="usage-segments" role="group" aria-label={label}>
    {values.map(name => <button type="button" key={name} onClick={() => change(name)} aria-pressed={name === value}>{name}</button>)}
  </div>;
}

export function Meter({ label, percent }: { label: string; percent: number }) {
  return <div className="usage-meter" role="meter" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
    <div style={{ width: percent + "%" }} />
  </div>;
}
