import { cloneElement, createContext, isValidElement, useContext, type ReactNode } from "react";
import type { Lang } from "./meta";

/// One phrase in both languages, for text written outside a slide: `t(...text)`.
export type Text = readonly [en: string, fr: string];

const NBSP = "\u00a0";

/// French sets a space before : ; ? ! % $ and inside « », and none of them may
/// break a line. Done here, so the slides are written with ordinary spaces.
function french(node: ReactNode): ReactNode {
  if (typeof node === "string") {
    return node
      .replace(/ (?=[:;?!%»]|(?:k|M|Md)?\$)/g, NBSP)
      .replace(/« /g, `«${NBSP}`)
      .replace(/(\d) (?=\d{3}(?!\d)|M\b)/g, `$1${NBSP}`);
  }
  if (Array.isArray(node)) return node.map(french);
  if (!isValidElement<{ children?: ReactNode }>(node)) return node;
  const { children } = node.props;
  if (children == null) return node;
  return Array.isArray(children)
    ? cloneElement(node, undefined, ...children.map(french))
    : cloneElement(node, undefined, french(children));
}

/// Digits with thousands separators. Not `toLocaleString("fr")`, whose space
/// differs between the server and older browsers and would break hydration.
const grouped = (n: number, digits = 0) => n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const frenchNumber = (en: string) => en.replaceAll(",", NBSP).replace(".", ",");

/// A slide's words and figures in one language.
function copyIn(lang: Lang) {
  const fr = lang === "fr";
  const number = (en: string) => (fr ? frenchNumber(en) : en);
  /// "$2.37M" in English, "2,37 M$" in French. Negatives take a real minus sign.
  const dollars = (n: number, digits: string, unit = "") => {
    const sign = n < 0 ? "−" : "";
    return fr ? `${sign}${number(digits)}${NBSP}${unit}$` : `${sign}$${digits}${unit}`;
  };

  function t(en: string, fr: string): string;
  function t(en: ReactNode, fr: ReactNode): ReactNode;
  function t(en: ReactNode, inFrench: ReactNode) {
    return fr ? french(inFrench) : en;
  }

  return {
    lang,
    t,
    months: fr
      ? ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."]
      : ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    /// Money for slides: $840k, $2.37M, $43.5M.
    money(n: number) {
      const a = Math.abs(n);
      if (a < 50) return dollars(0, "0");
      if (a < 1e4) return dollars(n, (a / 1e3).toFixed(1).replace(".0", ""), "k");
      if (a < 1e6) return dollars(n, String(Math.round(a / 1e3)), "k");
      if (a < 1e7) return dollars(n, (a / 1e6).toFixed(2), "M");
      return dollars(n, (a / 1e6).toFixed(1), "M");
    },
    /// Round amounts, with no digits a reader has to drop: $10k, $2M.
    short: (n: number) => (n < 1e6 ? dollars(n, String(n / 1e3), "k") : dollars(n, String(n / 1e6), "M")),
    /// Exact dollars, with cents when asked: $1,000, $57.50.
    usd: (n: number, digits = 0) => dollars(n, grouped(Math.abs(n), digits)),
    /// Whole numbers with thousands separators.
    count: (n: number) => number(grouped(n)),
    pct: (n: number, digits = 0) => `${number((n * 100).toFixed(digits))}${fr ? NBSP : ""}%`,
  };
}

export type Copy = ReturnType<typeof copyIn>;

export const COPY: Record<Lang, Copy> = { en: copyIn("en"), fr: copyIn("fr") };

const CopyContext = createContext(COPY.en);
export const CopyProvider = CopyContext.Provider;
export const useCopy = () => useContext(CopyContext);
