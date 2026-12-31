"use client";

import { ArrowLeft, ArrowRight, Maximize, Minimize, Printer } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Wordmark } from "@/components/Wordmark";
import { SLIDES } from "./slides";
import styles from "./deck.module.css";

const WIDTH = 1600;
const HEIGHT = 900;

/// Reads the slide number from `#12`, one-based, so a link can open any slide.
function slideFromHash() {
  const n = Number.parseInt(window.location.hash.slice(1), 10);
  return Number.isFinite(n) ? Math.min(Math.max(n - 1, 0), SLIDES.length - 1) : 0;
}

/// One slide. Memoized, so zooming and turning a page never redraw the other forty.
const Slide = memo(function Slide({ slide, number, active, scale }: { slide: (typeof SLIDES)[number]; number: number; active: boolean; scale: number }) {
  return (
    <section className={styles.slide} data-active={active || undefined}
      aria-hidden={!active} aria-label={`${number}. ${slide.chapter}`}
      style={{ "--scale": scale } as React.CSSProperties}>
      <div className={styles.slideHead}>
        <span>{slide.chapter}</span>
        <span>{String(number).padStart(2, "0")}</span>
      </div>
      {slide.render()}
    </section>
  );
});

/// The business plan deck: fixed 1600×900 slides scaled to the window, one on
/// screen at a time. Printing lays every slide out on its own page.
export function Deck() {
  const [index, setIndex] = useState(0);
  // `zoom` and `shift` take the slide from its place in the stage to filling the window.
  const [{ scale, zoom, shift }, setFit] = useState({ scale: 1, zoom: 1, shift: 0 });
  const [zoomed, setZoomed] = useState(false);
  const stage = useRef<HTMLDivElement>(null);

  const go = useCallback((next: number) => {
    const clamped = Math.min(Math.max(next, 0), SLIDES.length - 1);
    setIndex(clamped);
    history.replaceState(null, "", `#${clamped + 1}`);
  }, []);

  useEffect(() => {
    setIndex(slideFromHash());
    const onHash = () => setIndex(slideFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useLayoutEffect(() => {
    const host = stage.current;
    const deck = host?.parentElement;
    if (!host || !deck) return;
    // contentRect leaves the stage's padding out, so the slide keeps its margin.
    const observer = new ResizeObserver(([entry]) => {
      const { top, width, height } = entry.contentRect;
      const scale = Math.min(width / WIDTH, height / HEIGHT);
      setFit({
        scale,
        zoom: Math.min(deck.clientWidth / WIDTH, deck.clientHeight / HEIGHT) / scale,
        shift: deck.clientHeight / 2 - (host.offsetTop + top + height / 2),
      });
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (["ArrowRight", "PageDown", " ", "Enter"].includes(event.key)) go(index + 1);
      else if (["ArrowLeft", "PageUp", "Backspace"].includes(event.key)) go(index - 1);
      else if (event.key === "Home") go(0);
      else if (event.key === "End") go(SLIDES.length - 1);
      else if (event.key === "f") setZoomed(!zoomed);
      else if (event.key === "Escape" && zoomed) setZoomed(false);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, index, zoomed]);

  const current = SLIDES[index];
  const chapters = [...new Set(SLIDES.map((s) => s.chapter))];

  return (
    <div className={styles.deck} data-zoomed={zoomed || undefined}>
      <header className={`${styles.bar} ${styles.top}`}>
        <a href="/" className={styles.brand} aria-label="Carbon home"><Wordmark /></a>
        <span className={styles.barLabel}>Business plan · December 2026 · Confidential</span>
        <span className={styles.count}>{String(index + 1).padStart(2, "0")} / {SLIDES.length}</span>
      </header>

      <div className={styles.stage} ref={stage}>
        <div className={styles.frame}
          style={{ width: WIDTH * scale, height: HEIGHT * scale, "--zoom": zoom, "--shift": `${shift}px` } as React.CSSProperties}>
          <div className={styles.clip}>
            {SLIDES.map((slide, i) => <Slide key={slide.id} slide={slide} number={i + 1} active={i === index} scale={scale} />)}
          </div>
        </div>
      </div>

      <footer className={`${styles.bar} ${styles.bottom}`}>
        <nav className={styles.rail} aria-label="Chapters">
          {chapters.map((chapter) => {
            const first = SLIDES.findIndex((s) => s.chapter === chapter);
            const span = SLIDES.filter((s) => s.chapter === chapter).length;
            const on = current.chapter === chapter;
            return (
              <button key={chapter} type="button" className={styles.chapter} data-on={on || undefined}
                style={{ flexGrow: span }} onClick={() => go(first)}>
                <span className={styles.ticks}>
                  {Array.from({ length: span }, (_, k) => (
                    <i key={k} data-done={first + k <= index || undefined} />
                  ))}
                </span>
                <span className={styles.chapterName}>{chapter}</span>
              </button>
            );
          })}
        </nav>
        <div className={styles.controls}>
          <button type="button" className={styles.control} onClick={() => window.print()} aria-label="Print or save as PDF">
            <Printer />
          </button>
          <button type="button" className={styles.control} aria-label={zoomed ? "Zoom out" : "Zoom in"}
            onClick={(event) => {
              // Left focused, it would hold the controls open once an arrow key is pressed.
              if (event.detail) event.currentTarget.blur();
              setZoomed(!zoomed);
            }}>
            <span className={styles.swap}>
              <span className={styles.swapIcon} data-on={zoomed || undefined}><Minimize /></span>
              <span className={styles.swapIcon} data-on={!zoomed || undefined}><Maximize /></span>
            </span>
          </button>
          <button type="button" className={styles.control} onClick={() => go(index - 1)} disabled={index === 0}
            aria-label="Previous slide"><ArrowLeft /></button>
          <button type="button" className={styles.control} onClick={() => go(index + 1)}
            disabled={index === SLIDES.length - 1} aria-label="Next slide"><ArrowRight /></button>
        </div>
      </footer>
    </div>
  );
}
