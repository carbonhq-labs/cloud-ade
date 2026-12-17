import type { Metadata } from "next";

import { MarketingNav } from "@/components/home/MarketingNav";

import { OpenInApp } from "./client";

export const metadata: Metadata = {
  title: "Open in Carbon",
  description: "Open this thread in the Carbon desktop app.",
  robots: { index: false, follow: false },
};

/// Pull requests link here rather than to `carbon://`, which GitHub strips from
/// links. The page hands off to the app, with a button for when the browser
/// asks first or the app is not installed.
export default async function OpenSession({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const valid = /^[A-Za-z0-9-]{8,64}$/.test(id);
  return (
    <div
      data-home
      className="min-h-screen overflow-x-clip bg-black font-sans text-white antialiased light:bg-[#F4F4F2] light:text-[#0A0A0A]"
    >
      <MarketingNav />
      <main className="px-5 pb-[120px] sm:px-8">
        <div className="mx-auto w-full max-w-[960px]">
          <h1 className="pt-16 text-[28px] leading-[32px] font-normal tracking-[-0.03em] sm:pt-[101px] sm:text-[36px] sm:leading-[40px]">
            {valid ? "Opening the thread in Carbon." : "This link doesn’t name a thread."}
          </h1>
          <p className="mt-3 max-w-[560px] text-[16px] leading-6 text-white/60 light:text-black/55">
            {valid
              ? "The thread opens on the Mac that ran it. If nothing happens, open it yourself, or download Carbon."
              : "Check the link in the pull request and try again."}
          </p>
          {valid && <OpenInApp href={`carbon://session/${id}`} />}
        </div>
      </main>
    </div>
  );
}
