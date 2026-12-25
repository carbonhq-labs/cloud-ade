import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { MarketingFooter } from "@/components/home/MarketingFooter";
import { MarketingNav } from "@/components/home/MarketingNav";
import { FEATURES } from "@/lib/features";

export const dynamicParams = false;

type Props = { params: Promise<{ name: string }> };

export function generateStaticParams() {
  return FEATURES.map(({ slug }) => ({ name: slug }));
}

async function featureFrom(params: Props["params"]) {
  const { name } = await params;
  return FEATURES.find(({ slug }) => slug === name) ?? notFound();
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { name, line } = await featureFrom(params);
  // Stubs stay out of search. The sitemap already skips bracketed routes.
  return { title: `${name} - Carbon`, description: line, robots: { index: false, follow: false } };
}

export default async function FeaturePage({ params }: Props) {
  const { name, line } = await featureFrom(params);

  return (
    <div
      data-home
      className="min-h-screen overflow-x-clip bg-black font-sans text-white antialiased light:bg-white light:text-[#0A0A0A]"
    >
      <MarketingNav />
      <main className="px-5 pb-[120px] sm:px-8">
        <div data-page-part="intro" className="mx-auto w-full max-w-[960px]">
          <h1 className="pt-16 font-sans text-[28px] leading-[32px] font-normal tracking-[-0.03em] text-balance sm:pt-[101px] sm:text-[36px] sm:leading-[40px]">
            {name}
          </h1>
          <p className="mt-4 text-[16px] leading-6 tracking-[-0.01em] text-pretty text-[#7C7C7C] light:text-[#8A8A8A]">{line}</p>
        </div>
      </main>
      <MarketingFooter />
    </div>
  );
}
