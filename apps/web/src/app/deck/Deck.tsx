"use client";

import { ArrowLeft, ArrowRight, Maximize, Minimize, Printer } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Wordmark } from "@/components/Wordmark";
import { COPY, CopyProvider, useCopy } from "./copy";
import { EDITIONS, type Lang } from "./meta";
import { CHAPTERS, SLIDES } from "./slides";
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
  const copy = useCopy();
  const chapter = copy.t(...CHAPTERS[slide.chapter]);
  return (
    <section className={styles.slide} data-active={active || undefined}
      aria-hidden={!active} aria-label={`${number}. ${chapter}`}
      style={{ "--scale": scale } as React.CSSProperties}>
      <div className={styles.slideHead}>
        <span>{chapter}</span>
        <span>{String(number).padStart(2, "0")}</span>
      </div>
      {slide.render(copy)}
    </section>
  );
});

const LANGS: { id: Lang; label: string; name: string }[] = [
  { id: "en", label: "EN", name: "English" },
  { id: "fr", label: "FR", name: "Français" },
];

/// The business plan deck: fixed 1600×900 slides scaled to the window, one on
/// screen at a time. Printing lays every slide out on its own page. `edition`
/// is the language of the page it was opened on; the switch changes it in place.
export function Deck({ edition }: { edition: Lang }) {
  const [lang, setLang] = useState(edition);
  const copy = COPY[lang];
  const { t } = copy;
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

  // The address follows without a navigation, which would start the deck over.
  const speak = (next: Lang) => {
    setLang(next);
    document.title = EDITIONS[next].title;
    history.replaceState(null, "", `${EDITIONS[next].path}${window.location.hash}`);
  };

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
    <CopyProvider value={copy}>
      <div className={styles.deck} lang={lang} data-zoomed={zoomed || undefined}>
        <header className={`${styles.bar} ${styles.top}`}>
          <a href="/" className={styles.brand} aria-label={t("Carbon home", "Accueil de Carbon")}><Wordmark /></a>
          <span className={styles.barLabel}>{t("Business plan · December 2026 · Confidential", "Business plan · décembre 2026 · Confidentiel")}</span>
          <div className={styles.topEnd}>
            {/* Enter and Space press the switch here, rather than turning the slide. */}
            <div className={styles.langs} role="group" aria-label={t("Language", "Langue")}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}>
              {LANGS.map(({ id, label, name }) => (
                <button key={id} type="button" lang={id} aria-label={name} aria-pressed={lang === id}
                  onClick={(event) => {
                    if (event.detail) event.currentTarget.blur();
                    speak(id);
                  }}>{label}</button>
              ))}
            </div>
            <span className={styles.count}>{String(index + 1).padStart(2, "0")} / {SLIDES.length}</span>
          </div>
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
          <nav className={styles.rail} aria-label={t("Chapters", "Chapitres")}>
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
                  <span className={styles.chapterName}>{t(...CHAPTERS[chapter])}</span>
                </button>
              );
            })}
          </nav>
          <div className={styles.controls}>
            <button type="button" className={styles.control} onClick={() => window.print()} aria-label={t("Print or save as PDF", "Imprimer ou enregistrer en PDF")}>
              <Printer />
            </button>
            <button type="button" className={styles.control} aria-label={zoomed ? t("Zoom out", "Réduire") : t("Zoom in", "Agrandir")}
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
              aria-label={t("Previous slide", "Diapositive précédente")}><ArrowLeft /></button>
            <button type="button" className={styles.control} onClick={() => go(index + 1)}
              disabled={index === SLIDES.length - 1} aria-label={t("Next slide", "Diapositive suivante")}><ArrowRight /></button>
          </div>
        </footer>
      </div>
    </CopyProvider>
  );
}
