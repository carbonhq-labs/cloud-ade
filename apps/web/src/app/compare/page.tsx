import type { Metadata } from "next";
import { ArrowRight } from "lucide-react";

import { carbonFact, COMPARISONS, formatChecked, NO_LICENCE, type RowKey } from "./comparisons";
import { BODY, breadcrumbs, CARD, DownloadPanel, Heading, INSET, JsonLd, LINK, shareMetadata, Shell } from "./parts";

export const metadata: Metadata = shareMetadata(
  "Compare Carbon with other coding agent apps",
  "Carbon next to Conductor, Claude Code desktop, the Codex app, Grok Build (formerly Cursor), T3 Code, Orca and Emdash. Honest picks, with sources.",
  "/compare",
);

/// The reader's need first, then every app that answers it, Carbon or not.
const PICKS: { need: string; picks: string[]; why: string }[] = [
  {
    need: "Several agents, with design and documents beside the code",
    picks: ["Carbon"],
    why: "Runs Claude Code, Codex, Grok Build and others on your own accounts. Design and documents are in early access.",
  },
  {
    need: "Only Claude, with Anthropic’s cloud and phone apps",
    picks: ["claude-code-desktop"],
    why: "Made by Anthropic around one agent.",
  },
  {
    need: "Codex and ChatGPT in one place",
    picks: ["codex-app"],
    why: "Codex is part of the ChatGPT desktop app, with cloud tasks.",
  },
  {
    need: "A full code editor with agents inside",
    picks: ["grok-build"],
    why: "The editor Cursor became, with tab completion and extensions.",
  },
  {
    need: "Cloud workspaces someone else hosts",
    picks: ["conductor"],
    why: "Managed sandboxes for several agents, run from a Mac app.",
  },
  {
    need: "An open-source app on stable Windows",
    picks: ["t3-code", "orca", "emdash"],
    why: "T3 Code and Orca are MIT, and Emdash Classic is Apache-2.0. Carbon’s Windows app is in beta.",
  },
  {
    need: "Many more CLI agents, or issues from Jira",
    picks: ["orca", "emdash"],
    why: "Both support many more agents and trackers than Carbon builds in.",
  },
];

const OVERVIEW: RowKey[] = ["platforms", "agents", "licence"];
const OVERVIEW_LABELS = ["Desktop platforms", "Agents", "Licence"];

const overview = [
  { name: "Carbon", href: undefined, facts: OVERVIEW.map((key): string => carbonFact(key)) },
  ...COMPARISONS.map(({ slug, name, column, rows }) => ({
    name: column ?? name,
    href: `/compare/${slug}`,
    facts: OVERVIEW.map((key) => rows.find((row) => row.key === key)?.them ?? NO_LICENCE),
  })),
];

const CELL = "px-4 align-top text-[14px] leading-[21px] sm:px-5 sm:py-4";

export default function CompareHub() {
  const checked = COMPARISONS.map((comparison) => comparison.checked).sort()[0];

  return (
    <Shell>
      <JsonLd data={breadcrumbs([{ name: "Compare", path: "/compare" }])} />
      <div data-page-part="intro" className={INSET}>
        <h1 className="pt-16 text-[28px] leading-[32px] font-normal tracking-[-0.03em] text-balance sm:pt-[101px] sm:text-[36px] sm:leading-[40px]">
          Which coding agent app fits you?
        </h1>
        <p className={`mt-4 text-[16px] leading-6 tracking-[-0.01em] text-pretty ${BODY}`}>
          Carbon is one of several apps for working with coding agents. Pick it if you want more than one agent, on accounts you
          already have, with design and documents in the same window. For some needs another app is the better pick, and we say so.
        </p>
        <p className={`mt-4 text-[14px] leading-5 ${BODY}`}>
          Last checked <time dateTime={checked}>{formatChecked(checked)}</time>. Each comparison links its sources.
        </p>
      </div>

      <section data-page-part="section" className="mt-16">
        <Heading>Start from what you need</Heading>
        <dl className={`mt-8 ${CARD}`}>
          {PICKS.map(({ need, picks, why }) => (
            <div
              key={need}
              className="grid gap-x-8 gap-y-1 border-t border-white/10 px-5 py-5 first:border-t-0 sm:grid-cols-2 sm:px-6 light:border-black/10"
            >
              <dt className="text-[16px] leading-6 text-balance">{need}</dt>
              <dd className={`text-[16px] leading-6 ${BODY}`}>
                <span className="flex flex-wrap gap-x-4">
                  {picks.map((pick) => {
                    const comparison = COMPARISONS.find(({ slug }) => slug === pick);
                    return comparison ? (
                      <a key={pick} href={`/compare/${pick}`} className={`text-white light:text-[#0A0A0A] ${LINK}`}>
                        {comparison.name}
                      </a>
                    ) : (
                      <span key={pick} className="text-white light:text-[#0A0A0A]">{pick}</span>
                    );
                  })}
                </span>
                <span className="mt-1 block text-[14px] leading-[21px]">{why}</span>
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section data-page-part="section" className="mt-[88px]">
        <Heading>Read a comparison</Heading>
        <ul className="mt-8 grid gap-4 sm:grid-cols-2">
          {COMPARISONS.map(({ slug, name, hub }) => (
            <li key={slug}>
              <a
                href={`/compare/${slug}`}
                className={`group flex h-full flex-col p-6 transition-colors hover:border-white/30 light:hover:border-black/25 ${CARD}`}
              >
                <span className="flex items-center justify-between gap-3 text-[16px] leading-6 font-medium">
                  Carbon vs {name}
                  <ArrowRight aria-hidden className="size-4 shrink-0 opacity-50 transition-opacity group-hover:opacity-100" />
                </span>
                <span className={`mt-2 text-[14px] leading-[21px] ${BODY}`}>{hub}</span>
              </a>
            </li>
          ))}
        </ul>
      </section>

      <section data-page-part="section" className="mt-[88px]">
        <Heading>All of them at a glance</Heading>
        <table role="table" className={`mt-8 block w-full border-separate border-spacing-0 overflow-hidden text-left sm:table sm:table-fixed ${CARD}`}>
          <caption className="sr-only">Platforms, agents and licence of each app</caption>
          <thead role="rowgroup" className="sr-only sm:not-sr-only sm:table-header-group">
            <tr role="row" className="sm:table-row">
              <th role="columnheader" scope="col" className={`${CELL} font-medium sm:w-[19%]`}>App</th>
              {OVERVIEW_LABELS.map((label) => (
                <th key={label} role="columnheader" scope="col" className={`${CELL} font-medium`}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup" className="block sm:table-row-group">
            {overview.map(({ name, href, facts }) => (
              <tr
                key={name}
                role="row"
                className="block border-t border-white/10 py-5 first:border-t-0 sm:table-row light:border-black/10 sm:[&>*]:border-t sm:[&>*]:border-white/10 sm:light:[&>*]:border-black/10"
              >
                <th role="rowheader" scope="row" className={`${CELL} block text-[16px] font-medium sm:table-cell sm:text-[14px]`}>
                  {href ? <a href={href} className={LINK}>{name}</a> : name}
                </th>
                {facts.map((fact, index) => (
                  <td key={OVERVIEW[index]} role="cell" className={`${CELL} mt-3 block sm:table-cell ${BODY}`}>
                    <span aria-hidden className="block text-white sm:hidden light:text-[#0A0A0A]">{OVERVIEW_LABELS[index]}</span>
                    {fact}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <DownloadPanel title="See if Carbon fits.">
        Carbon is free to download. Attach a project, pick an agent you already use, and try one real task.
      </DownloadPanel>
    </Shell>
  );
}
