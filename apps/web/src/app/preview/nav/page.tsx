import type { Metadata } from "next";

import { SchemeToggle } from "@/components/home/SchemeToggle";

import { BarSwap, Dropdown, FullScreen, HoverPanel, SecondRow } from "./Variants";

export const metadata: Metadata = { title: "Features nav variants", robots: { index: false, follow: false } };

const VARIANTS = [
  {
    id: "dropdown", name: "Dropdown", Nav: Dropdown,
    desktop: "Click Features and a short list drops down under it.",
    phone: "Features unfolds inside the menu.",
  },
  {
    id: "hover-panel", name: "Hover panel", Nav: HoverPanel,
    desktop: "Point at Features and a panel as wide as the page opens, with a line on each one. A click keeps it open.",
    phone: "The menu lists every feature with its line, already open.",
  },
  {
    id: "second-row", name: "Second row", Nav: SecondRow,
    desktop: "Click Features and a second row opens under the bar. It pushes the page down and stays until you close it.",
    phone: "Features sits on the bar itself, and its row scrolls sideways.",
  },
  {
    id: "bar-swap", name: "Bar swap", Nav: BarSwap,
    desktop: "Click Features and the bar's own links turn into the features. Back returns them.",
    phone: "The menu's list turns into the features, with a way back.",
  },
  {
    id: "full-screen", name: "Full screen", Nav: FullScreen,
    desktop: "Click Features and a large index covers the page.",
    phone: "The same index opens over the menu.",
  },
];

/// Five ways for the live nav (MarketingNav) to open the feature pages, to pick
/// one from. Each bar sticks to the top of its own section, as it would on a page.
export default function NavPreview() {
  return (
    <div
      data-home
      className="min-h-screen overflow-x-clip bg-black font-sans text-white antialiased light:bg-white light:text-[#0A0A0A]"
    >
      <main>
        <div className="px-5 pb-16 sm:px-8">
          <div className="mx-auto w-full max-w-[960px]">
            <div className="flex items-start justify-between gap-4 pt-16">
              <h1 className="text-[28px] leading-[32px] tracking-[-0.03em] sm:text-[36px] sm:leading-[40px]">Features in the nav</h1>
              <SchemeToggle className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-lg focus-visible:outline-2 focus-visible:outline-current" />
            </div>
            <p className="mt-3 text-[16px] leading-6 text-[#7C7C7C] light:text-[#8A8A8A]">
              Five ways to open it. Each bar works: use the mouse, the keyboard or a phone-sized window.
            </p>
            <ol className="mt-6 flex flex-wrap gap-x-5 gap-y-1 text-[15px]">
              {VARIANTS.map(({ id, name }, i) => (
                <li key={id}><a href={`#${id}`} className="flex min-h-11 items-center underline underline-offset-4">{i + 1}. {name}</a></li>
              ))}
            </ol>
          </div>
        </div>
        <div>
          {VARIANTS.map(({ id, name, desktop, phone, Nav }, i) => (
            <section
              key={id} id={id} aria-labelledby={`${id}-title`}
              className="min-h-[720px] border-t border-white/15 light:border-black/10"
            >
              <Nav />
              <div className="px-5 pb-16 sm:px-8">
                <div className="mx-auto w-full max-w-[960px]">
                  <h2 id={`${id}-title`} className="pt-16 text-[28px] leading-[32px] tracking-[-0.03em]">{i + 1}. {name}</h2>
                  <dl className="mt-4 max-w-[620px] space-y-3 text-[16px] leading-6 text-pretty text-[#A1A1A1] light:text-[#5C5C5C] [&_dt]:text-white light:[&_dt]:text-[#0A0A0A]">
                    <div><dt>Desktop</dt><dd>{desktop}</dd></div>
                    <div><dt>Phone</dt><dd>{phone}</dd></div>
                  </dl>
                </div>
              </div>
            </section>
          ))}
        </div>
      </main>
    </div>
  );
}
