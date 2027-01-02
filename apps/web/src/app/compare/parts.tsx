import { Fragment, type ReactNode } from "react";

import { DownloadButton } from "@/components/DownloadButton";
import { MarketingFooter } from "@/components/home/MarketingFooter";
import { MarketingNav } from "@/components/home/MarketingNav";
import { SITE } from "@/lib/links";
import { carbonFact, ROW_LABELS, type Comparison, type Source } from "./comparisons";

export const BODY = "text-[#A1A1A1] light:text-[#5C5C5C]";
export const INK = "text-white light:text-[#0A0A0A]";
export const INSET = "lg:ml-[102px] lg:max-w-[756px]";
export const CARD = "rounded-xl border border-white/15 bg-[#0e0e0f] light:border-black/10 light:bg-white";
export const LINK =
  "underline decoration-white/30 underline-offset-4 transition-colors hover:decoration-current light:decoration-black/30";

const SHARE_IMAGE = { url: "/opengraph-image.png", width: 1200, height: 630, type: "image/png", alt: "Carbon. Build with agents." };

/// Canonical, Open Graph and Twitter tags for one comparison page.
export function shareMetadata(title: string, description: string, path: string) {
  return {
    title: `${title} - Carbon`,
    description,
    alternates: { canonical: path },
    openGraph: { title, description, url: path, siteName: "Carbon", type: "website" as const, images: [SHARE_IMAGE] },
    twitter: { card: "summary_large_image" as const, title, description },
  };
}

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div
      data-home
      className="min-h-screen overflow-x-clip bg-black font-sans text-white antialiased light:bg-white light:text-[#0A0A0A]"
    >
      <MarketingNav />
      <main className="px-5 pb-[120px] sm:px-8">
        <div className="mx-auto w-full max-w-[960px]">{children}</div>
      </main>
      <MarketingFooter />
    </div>
  );
}

export function Heading({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <h2
      id={id}
      className="scroll-mt-[100px] text-[24px] leading-[30px] font-normal tracking-[-0.03em] text-balance sm:text-[28px] sm:leading-[34px]"
    >
      {children}
    </h2>
  );
}

export function JsonLd({ data }: { data: object }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }}
    />
  );
}

/// Breadcrumb data for the trail drawn at the top of a page.
export function breadcrumbs(trail: { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: trail.map(({ name, path }, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name,
      item: `${SITE}${path}`,
    })),
  };
}

function SourceRef({ source, number }: { source: Source; number: number }) {
  return (
    <a
      href={source.url}
      aria-label={`Source ${number}: ${source.label}`}
      className={`py-2 text-[12px] tabular-nums ${LINK}`}
    >
      [{number}]
    </a>
  );
}

const CELL = "px-4 align-top text-[14px] leading-[21px] sm:px-5 sm:py-4";

/// Two columns of facts under a row heading. On a phone each heading takes its
/// own line, so the explicit roles keep it a table once `display` changes.
export function FactTable({ comparison }: { comparison: Comparison }) {
  const keys = Object.keys(comparison.sources);
  const column = comparison.column ?? comparison.name;
  return (
    <table role="table" className={`mt-8 block w-full border-separate border-spacing-0 overflow-hidden text-left sm:table sm:table-fixed ${CARD}`}>
      <caption className="sr-only">
        Carbon and {column}, compared
      </caption>
      <thead role="rowgroup" className="block sm:table-header-group">
        <tr role="row" className="grid grid-cols-2 sm:table-row">
          <td role="cell" className="hidden sm:table-cell sm:w-[22%]" />
          <th role="columnheader" scope="col" className={`${CELL} py-3 font-medium sm:w-[39%]`}>Carbon</th>
          <th role="columnheader" scope="col" className={`${CELL} py-3 font-medium sm:w-[39%]`}>{column}</th>
        </tr>
      </thead>
      <tbody role="rowgroup" className="block sm:table-row-group">
        {comparison.rows.map(({ key, them, source }) => (
          <tr
            key={key}
            role="row"
            className="grid grid-cols-2 border-t border-white/10 pt-3 pb-4 sm:table-row light:border-black/10 sm:[&>*]:border-t sm:[&>*]:border-white/10 sm:light:[&>*]:border-black/10"
          >
            <th
              role="rowheader"
              scope="row"
              className={`${CELL} col-span-2 pb-1.5 font-normal ${BODY}`}
            >
              {ROW_LABELS[key]}
            </th>
            <td role="cell" className={CELL}>{carbonFact(key)}</td>
            <td role="cell" className={CELL}>
              {them}
              {[source].flat().map((name) => (
                <Fragment key={name}>
                  {"\u00a0"}
                  <SourceRef source={comparison.sources[name]} number={keys.indexOf(name) + 1} />
                </Fragment>
              ))}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function DownloadPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section data-page-part="section" className="mt-[120px] rounded-[8px] border border-white/15 bg-white/[0.03] p-6 sm:p-8 light:border-black/10 light:bg-black/[0.02]">
      <Heading>{title}</Heading>
      <p className={`mt-3 max-w-[560px] text-[16px] leading-6 ${BODY}`}>{children}</p>
      <div className="mt-6">
        <DownloadButton
          from="cta"
          className="inline-flex min-h-10 items-center gap-2 rounded-[8px] bg-white px-4 text-[14px] font-medium text-[#0A0A0A] shadow-[inset_0_-1px_0_rgb(0_0_0/24%),0_2px_4px_rgb(0_0_0/16%)] transition-opacity hover:opacity-90 light:bg-[#0A0A0A] light:text-white"
        />
      </div>
    </section>
  );
}
