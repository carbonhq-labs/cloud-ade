import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { CARBON_SOURCES, COMPARISONS, formatChecked, type Source } from "../comparisons";
import { BODY, breadcrumbs, CARD, DownloadPanel, FactTable, Heading, INK, INSET, JsonLd, LINK, shareMetadata, Shell } from "../parts";

export const dynamicParams = false;

type Props = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return COMPARISONS.map(({ slug }) => ({ slug }));
}

async function find(params: Props["params"]) {
  const { slug } = await params;
  return COMPARISONS.find((comparison) => comparison.slug === slug) ?? notFound();
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug, title, description } = await find(params);
  return shareMetadata(title, description, `/compare/${slug}`);
}

function SourceList({ sources, numbered }: { sources: Source[]; numbered?: boolean }) {
  const List = numbered ? "ol" : "ul";
  return (
    <List className={`mt-3 space-y-2 text-[14px] leading-[21px] ${BODY}`}>
      {sources.map(({ label, url }, index) => (
        <li key={url} className="flex gap-2">
          {numbered && <span aria-hidden className="w-6 shrink-0 tabular-nums">{index + 1}.</span>}
          <a href={url} className={LINK}>{label}</a>
        </li>
      ))}
    </List>
  );
}

export default async function ComparePage({ params }: Props) {
  const comparison = await find(params);
  const { name, heading, intro, checked, pickCarbon, pickThem, differences, chooseThem, moving, faq, rows, sources } = comparison;
  const short = comparison.short ?? name;
  const others = COMPARISONS.filter((other) => other !== comparison);

  return (
    <Shell>
      <JsonLd data={breadcrumbs([{ name: "Compare", path: "/compare" }, { name, path: `/compare/${comparison.slug}` }])} />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: faq.map(({ question, answer }) => ({
            "@type": "Question",
            name: question,
            acceptedAnswer: { "@type": "Answer", text: answer },
          })),
        }}
      />
      <div data-page-part="intro" className={INSET}>
        <nav aria-label="Breadcrumb" className={`pt-10 text-[14px] leading-5 sm:pt-16 ${BODY}`}>
          <ol className="flex flex-wrap gap-2">
            <li><a href="/compare" className={LINK}>Compare</a></li>
            <li aria-hidden>/</li>
            <li aria-current="page">{name}</li>
          </ol>
        </nav>
        <h1 className="mt-6 text-[28px] leading-[32px] font-normal tracking-[-0.03em] text-balance sm:text-[36px] sm:leading-[40px]">
          {heading}
        </h1>
        <p className={`mt-4 text-[16px] leading-6 tracking-[-0.01em] text-pretty ${BODY}`}>{intro}</p>
        <p className={`mt-4 text-[14px] leading-5 ${BODY}`}>
          Last checked <time dateTime={checked}>{formatChecked(checked)}</time>. <a href="#sources" className={LINK}>See the sources</a>.
        </p>
      </div>

      <section data-page-part="section" aria-label="Short answer" className="mt-12 grid gap-4 sm:grid-cols-2">
        {[
          { app: "Carbon", when: pickCarbon },
          { app: short, when: pickThem },
        ].map(({ app, when }) => (
          <div key={app} className={`p-6 ${CARD}`}>
            <h2 className="text-[16px] leading-6 font-medium">Pick {app} if</h2>
            <p className={`mt-2 text-[16px] leading-6 text-pretty ${BODY}`}>{when}</p>
          </div>
        ))}
      </section>

      <section data-page-part="section" className="mt-[88px]">
        <Heading>Side by side</Heading>
        <FactTable comparison={comparison} />
        {rows.some(({ them }) => /not documented/i.test(them)) && (
          <p className={`mt-3 text-[14px] leading-5 ${BODY}`}>
            “Not documented” means we found nothing about it in the vendor’s public pages.
          </p>
        )}
      </section>

      <section data-page-part="section" className={`mt-[88px] ${INSET}`}>
        <Heading>What differs most</Heading>
        <div className="mt-8 space-y-8">
          {differences.map(({ title, body }) => (
            <div key={title}>
              <h3 className="text-[18px] leading-6 font-medium tracking-[-0.01em]">{title}</h3>
              <p className={`mt-2 text-[16px] leading-[26px] text-pretty ${BODY}`}>{body}</p>
            </div>
          ))}
        </div>
      </section>

      <section data-page-part="section" className={`mt-[88px] ${INSET}`}>
        <Heading>Choose {short} if…</Heading>
        <ul className={`mt-6 list-disc space-y-3 pl-5 text-[16px] leading-6 ${BODY}`}>
          {chooseThem.map((reason) => <li key={reason} className="pl-1">{reason}</li>)}
        </ul>
      </section>

      <section data-page-part="section" className={`mt-[88px] ${INSET}`}>
        <Heading>{moving.title}</Heading>
        <ol className={`mt-6 list-decimal space-y-3 pl-5 text-[16px] leading-6 ${BODY}`}>
          {moving.steps.map((step) => <li key={step} className="pl-1">{step}</li>)}
        </ol>
      </section>

      <section data-page-part="section" className={`mt-[88px] ${INSET}`}>
        <Heading>Questions</Heading>
        <dl className="mt-8 space-y-6">
          {faq.map(({ question, answer }) => (
            <div key={question}>
              <dt className={`text-[16px] leading-6 font-medium ${INK}`}>{question}</dt>
              <dd className={`mt-1 text-[16px] leading-[26px] text-pretty ${BODY}`}>{answer}</dd>
            </div>
          ))}
        </dl>
      </section>

      <DownloadPanel title="Try Carbon on your next task.">
        Carbon is free to download. Bring the agents and accounts you already use, and keep {short} installed while you decide.
      </DownloadPanel>

      <section data-page-part="section" id="sources" className={`mt-[88px] scroll-mt-[100px] ${INSET}`}>
        <Heading>Sources</Heading>
        <p className={`mt-3 text-[14px] leading-[21px] ${BODY}`}>
          Checked on <time dateTime={checked}>{formatChecked(checked)}</time>. Products change often, so follow a link before you
          rely on a detail. Names belong to their owners, and Carbon is not affiliated with them.
        </p>
        <div className="mt-6 grid gap-8 sm:grid-cols-2">
          <div>
            <h3 className="text-[14px] leading-5 font-medium">About {name}</h3>
            <SourceList sources={Object.values(sources)} numbered />
          </div>
          <div>
            <h3 className="text-[14px] leading-5 font-medium">About Carbon</h3>
            <SourceList sources={CARBON_SOURCES} />
          </div>
        </div>
      </section>

      <nav aria-label="Other comparisons" className={`mt-[88px] ${INSET}`}>
        <h2 className="text-[16px] leading-6 font-medium">Compare Carbon with</h2>
        <ul className={`mt-3 flex flex-wrap gap-x-5 gap-y-2 text-[16px] leading-7 ${BODY}`}>
          {others.map((other) => (
            <li key={other.slug}><a href={`/compare/${other.slug}`} className={LINK}>{other.name}</a></li>
          ))}
        </ul>
      </nav>
    </Shell>
  );
}
