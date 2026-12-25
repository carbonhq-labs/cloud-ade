"use client";

import { ArrowLeft, ChevronDown, ChevronRight } from "lucide-react";
import Image from "next/image";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { AppleGlyph } from "@/components/AppleGlyph";
import { SiteLinks } from "@/components/home/SiteLinks";
import live from "@/components/home/marketing-nav.module.css";
import { FEATURES, featureHref } from "@/lib/features";
import styles from "./nav.module.css";

const LINK = "flex min-h-11 items-center gap-1 whitespace-nowrap opacity-70 transition-opacity hover:opacity-100 aria-expanded:opacity-100";
const SITE_LINKS = "[&>a]:flex [&>a]:min-h-11 [&>a]:items-center [&>a]:opacity-70 [&>a]:transition-opacity [&>a:hover]:opacity-100";
const MENU = `${live.menu} bg-[#121212] text-[#f2f2ef] light:bg-white light:text-[#0c0c0d]`;
const MUTED = "text-[#a1a1a1] light:text-[#5c5c5c]";
const SURFACE = "border-white/12 bg-[#121212] light:border-black/10 light:bg-white";

function Wordmark() {
  return (
    <a href="/" aria-label="Carbon home" className="flex min-h-11 items-center justify-self-start">
      <Image src="/design-proposals/carbon-for-designers/wordmark.svg" width={1320} height={240} alt="" className="h-[22px] w-auto invert light:invert-0" />
    </a>
  );
}

function MenuIcon() {
  return <span className={live.icon} aria-hidden="true"><i /><i /><i /></span>;
}

function Chevron() {
  return <ChevronDown aria-hidden="true" className={`size-4 ${styles.chevron}`} />;
}

function FeatureLinks({ lines = false, className }: { lines?: boolean; className?: string }) {
  return FEATURES.map((feature) => (
    <li key={feature.slug}>
      <a href={featureHref(feature)} className={className}>
        <span>{feature.name}</span>
        {lines && <span className={`${styles.line} ${MUTED}`}>{feature.line}</span>}
      </a>
    </li>
  ));
}

/// Open state for something the bar opens in place: Escape closes it and hands
/// focus back, and so does a press or a Tab that lands outside `scope`.
function useDisclosure(scope: RefObject<HTMLElement | null>, { stays = false } = {}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (target: EventTarget | null) => target instanceof Node && !scope.current?.contains(target);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (scope.current?.contains(document.activeElement)) trigger.current?.focus();
      setOpen(false);
    };
    const onLeave = (event: Event) => { if (outside(event.target)) setOpen(false); };
    addEventListener("keydown", onKey);
    if (!stays) {
      addEventListener("pointerdown", onLeave);
      addEventListener("focusin", onLeave);
    }
    return () => {
      removeEventListener("keydown", onKey);
      removeEventListener("pointerdown", onLeave);
      removeEventListener("focusin", onLeave);
    };
  }, [open, scope, stays]);

  return { open, setOpen, trigger };
}

function useDialog(onClosed?: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return {
    ref, open,
    show: () => { ref.current?.showModal(); setOpen(true); },
    close: () => ref.current?.close(),
    onClose: () => { setOpen(false); onClosed?.(); },
  };
}

/// The live nav's bar: wordmark, links, Download, and the phone menu under 760px.
function Bar({ children, menu, solid = false, className = "", hideDownload = "" }: {
  children: ReactNode; menu: ReactNode; solid?: boolean; className?: string; hideDownload?: string;
}) {
  return (
    <header className={`sticky top-0 z-50 text-[#f2f2ef] light:text-[#0e0e0e] ${className}`}>
      <div aria-hidden="true" className={`${live.edge} bg-linear-to-b from-black/55 to-black/0 light:from-white/55 light:to-white/0`}>
        <i /><i /><i />
      </div>
      <div aria-hidden="true" data-open={solid} className={`${styles.solid} ${SURFACE}`} />
      <div className="grid h-[68px] grid-cols-[1fr_auto_1fr] items-center px-[clamp(20px,3vw,40px)] max-[760px]:h-[60px] max-[760px]:grid-cols-[1fr_auto_auto] max-[760px]:pr-2.5">
        <Wordmark />
        {children}
        <a href="/download" className={`inline-flex h-10 items-center justify-self-end gap-2 rounded-full bg-[#f2f2ef] px-[18px] text-[15px] leading-none font-medium text-[#0e0e0e] max-[760px]:hidden light:bg-[#0e0e0e] light:text-white ${hideDownload}`}>
          <AppleGlyph className="size-4 shrink-0" />
          Download
        </a>
        {menu}
      </div>
    </header>
  );
}

function DesktopLinks({ children }: { children: ReactNode }) {
  return (
    <nav aria-label="Main" className={`flex gap-7 text-[15px] max-[900px]:gap-5 max-[760px]:hidden ${SITE_LINKS}`}>
      {children}
      <SiteLinks />
    </nav>
  );
}

function PhoneMenu({ children, onClosed, onBack }: { children: ReactNode; onClosed?: () => void; onBack?: () => void }) {
  const id = useId();
  const { ref, open, show, close, onClose } = useDialog(onClosed);

  useEffect(() => {
    const wide = matchMedia("(min-width: 761px)");
    const closeOnWide = () => { if (wide.matches) ref.current?.close(); };
    wide.addEventListener("change", closeOnWide);
    return () => wide.removeEventListener("change", closeOnWide);
  }, [ref]);

  return (
    <>
      <button type="button" aria-label="Open menu" aria-haspopup="dialog" aria-controls={id} aria-expanded={open} className={`${live.toggle} col-start-3 justify-self-end`} onClick={show}>
        <MenuIcon />
      </button>
      <dialog
        id={id} ref={ref} aria-label="Site menu" className={MENU}
        // React hands a dialog the close and cancel of one nested inside it.
        onClose={(event) => { if (event.target === event.currentTarget) onClose(); }}
        onCancel={(event) => {
          if (event.target !== event.currentTarget || !onBack) return;
          event.preventDefault();
          onBack();
        }}
      >
        <div className={live.layout}>
          <div className={live.head}>
            <Wordmark />
            <button autoFocus type="button" aria-label="Close menu" className={live.toggle} onClick={close}><MenuIcon /></button>
          </div>
          <nav aria-label="Main" className={live.links}>{children}</nav>
          <a href="/download" className={`${live.download} bg-[#f2f2ef] text-[#0c0c0d] light:bg-[#0c0c0d] light:text-white`}>Download Carbon</a>
        </div>
      </dialog>
    </>
  );
}

function MenuFold() {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={styles.menuItem} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        Features<Chevron />
      </button>
      <ul id={id} hidden={!open} className={styles.menuSub}><FeatureLinks /></ul>
    </>
  );
}

export function Dropdown() {
  const id = useId();
  const scope = useRef<HTMLDivElement>(null);
  const { open, setOpen, trigger } = useDisclosure(scope);

  return (
    <Bar menu={<PhoneMenu><MenuFold /><SiteLinks /></PhoneMenu>}>
      <DesktopLinks>
        <div ref={scope} className="relative">
          <button ref={trigger} type="button" aria-expanded={open} aria-controls={id} className={`${LINK} ${styles.trigger}`} onClick={() => setOpen(!open)}>
            Features<Chevron />
          </button>
          <ul id={id} data-open={open} className={`${styles.pop} ${SURFACE} absolute top-full -left-4 w-48 rounded-xl border p-1.5 shadow-[0_16px_40px_-12px_rgb(0_0_0/45%)]`}>
            <FeatureLinks className={styles.dropLink} />
          </ul>
        </div>
      </DesktopLinks>
    </Bar>
  );
}

export function HoverPanel() {
  const id = useId();
  const scope = useRef<HTMLDivElement>(null);
  const { open, setOpen, trigger } = useDisclosure(scope);
  const pinned = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // The delay lets the pointer cross Features without opening it, and leave
  // for a moment without losing the panel.
  const hover = useCallback((to: boolean) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!pinned.current) setOpen(to);
    }, to ? 80 : 200);
  }, [setOpen]);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => { if (!open) pinned.current = false; }, [open]);

  return (
    <Bar
      solid={open}
      menu={
        <PhoneMenu>
          <h2 className={`${styles.menuHeading} ${MUTED}`}>Features</h2>
          <ul className={styles.menuLines}><FeatureLinks lines /></ul>
          <SiteLinks />
        </PhoneMenu>
      }
    >
      <DesktopLinks>
        <div
          ref={scope} className="-my-3"
          onPointerEnter={(event) => { if (event.pointerType === "mouse") hover(true); }}
          onPointerLeave={(event) => { if (event.pointerType === "mouse") hover(false); }}
        >
          <button
            ref={trigger} type="button" aria-expanded={open} aria-controls={id} className={`${LINK} ${styles.trigger} h-[68px]`}
            onClick={() => {
              clearTimeout(timer.current);
              // The hover has usually opened it already, so the first click keeps it rather than shutting it.
              const keep = !open || !pinned.current;
              pinned.current = keep;
              setOpen(keep);
            }}
          >
            Features<Chevron />
          </button>
          <div id={id} data-open={open} className={`${styles.pop} ${SURFACE} absolute inset-x-0 top-full border-b`}>
            <ul className="mx-auto grid w-full max-w-[1120px] grid-cols-4 gap-2 px-6 pt-2 pb-8 max-[1000px]:grid-cols-3">
              <FeatureLinks lines className={styles.panelLink} />
            </ul>
          </div>
        </div>
      </DesktopLinks>
    </Bar>
  );
}

export function SecondRow() {
  const id = useId();
  const scope = useRef<HTMLElement>(null);
  const { open, setOpen, trigger } = useDisclosure(scope, { stays: true });

  return (
    <Bar solid={open} className={open ? styles.withRow : styles.withoutRow} menu={<PhoneMenu><SiteLinks /></PhoneMenu>}>
      {/* The row is drawn under the bar but sits after its button here, so Tab goes straight into it. */}
      <nav ref={scope} aria-label="Main" className={`flex gap-7 text-[15px] max-[900px]:gap-5 max-[760px]:[&>a]:hidden ${SITE_LINKS}`}>
        <button ref={trigger} type="button" aria-expanded={open} aria-controls={id} className={`${LINK} ${styles.trigger} max-[760px]:px-2`} onClick={() => setOpen(!open)}>
          Features<Chevron />
        </button>
        <ul id={id} data-open={open} className={styles.row}><FeatureLinks className={styles.rowLink} /></ul>
        <SiteLinks />
      </nav>
    </Bar>
  );
}

function MenuSwap({ swapped, onSwap }: { swapped: boolean; onSwap: (to: boolean) => void }) {
  const back = useRef<HTMLButtonElement>(null);
  const features = useRef<HTMLButtonElement>(null);
  const was = useRef(swapped);
  useEffect(() => {
    if (was.current === swapped) return;
    was.current = swapped;
    (swapped ? back : features).current?.focus();
  }, [swapped]);

  if (!swapped) {
    return (
      <>
        <button ref={features} type="button" className={styles.menuItem} onClick={() => onSwap(true)}>
          Features<ChevronRight aria-hidden="true" className="size-5" />
        </button>
        <SiteLinks />
      </>
    );
  }
  return (
    <>
      <button ref={back} type="button" className={`${styles.menuItem} ${styles.menuBack} ${MUTED}`} onClick={() => onSwap(false)}>
        <ArrowLeft aria-hidden="true" className="size-4" />Back
      </button>
      <ul aria-label="Features"><FeatureLinks /></ul>
    </>
  );
}

export function BarSwap() {
  const scope = useRef<HTMLElement>(null);
  const { open, setOpen, trigger } = useDisclosure(scope);
  const back = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  const [menuSwapped, setMenuSwapped] = useState(false);

  // The pressed button leaves with the list it was in, so focus goes to its opposite.
  useEffect(() => {
    if (was.current === open) return;
    was.current = open;
    if (open) back.current?.focus();
    else if (document.activeElement === document.body) trigger.current?.focus({ preventScroll: true });
  }, [open, trigger]);

  return (
    <Bar
      hideDownload={open ? "max-[940px]:hidden" : ""}
      menu={
        <PhoneMenu onClosed={() => setMenuSwapped(false)} onBack={menuSwapped ? () => setMenuSwapped(false) : undefined}>
          <MenuSwap swapped={menuSwapped} onSwap={setMenuSwapped} />
        </PhoneMenu>
      }
    >
      <nav ref={scope} aria-label="Main" className={`text-[15px] max-[760px]:hidden ${SITE_LINKS}`}>
        {open ? (
          <div key="features" className={`${styles.swap} flex gap-7 max-[1000px]:gap-4`}>
            <button ref={back} type="button" aria-label="Back to the main links" className={`${LINK} ${styles.trigger}`} onClick={() => setOpen(false)}>
              <ArrowLeft aria-hidden="true" className="size-4" />Back
            </button>
            <ul aria-label="Features" className="flex gap-7 max-[1000px]:gap-4"><FeatureLinks className={LINK} /></ul>
          </div>
        ) : (
          <div key="site" className={`${styles.swap} flex gap-7 max-[900px]:gap-5 ${SITE_LINKS}`}>
            <button ref={trigger} type="button" className={`${LINK} ${styles.trigger}`} onClick={() => setOpen(true)}>
              Features<ChevronRight aria-hidden="true" className="size-4" />
            </button>
            <SiteLinks />
          </div>
        )}
      </nav>
    </Bar>
  );
}

export function FullScreen() {
  const id = useId();
  const { ref, open, show, close, onClose } = useDialog();
  const opener = { type: "button", "aria-haspopup": "dialog", "aria-controls": id, "aria-expanded": open, onClick: show } as const;

  return (
    <>
      <Bar menu={<PhoneMenu><button {...opener} className={styles.menuItem}>Features</button><SiteLinks /></PhoneMenu>}>
        <DesktopLinks><button {...opener} className={`${LINK} ${styles.trigger}`}>Features</button></DesktopLinks>
      </Bar>
      <dialog id={id} ref={ref} aria-label="Features" className={MENU} onClose={onClose}>
        <div className={live.layout}>
          <div className={`${live.head} ${styles.indexHead}`}>
            <Wordmark />
            <button autoFocus type="button" aria-label="Close features" className={`${live.toggle} ${styles.indexClose}`} onClick={close}><MenuIcon /></button>
          </div>
          <nav aria-label="Features" className={styles.index}><ul><FeatureLinks lines className={styles.indexLink} /></ul></nav>
        </div>
      </dialog>
    </>
  );
}
