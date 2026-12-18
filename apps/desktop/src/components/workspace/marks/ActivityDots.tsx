import { memo, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { isAppActive, onAppActiveChange } from "@/lib/appActive";
import { channel } from "@/lib/channel";
import { defaultMotions, motions, type DotState, type Motion } from "./dotMotions";
import "./activity-dots.css";

const key = "carbon.thread.activityDots";
type Choices = Partial<Record<DotState, string>>;
const changes = channel<void>();
let choices = readLocalStorage<Choices>(key, {}) ?? {};

function refresh(e: StorageEvent) {
  if (e.key !== key && e.key !== null) return;
  choices = readLocalStorage<Choices>(key, {}) ?? {};
  changes.emit();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", refresh);
  import.meta.hot?.dispose(() => window.removeEventListener("storage", refresh));
}

export function chooseMotion(state?: DotState, motion?: Motion) {
  choices = state && motion ? { ...choices, [state]: motion.name } : {};
  writeLocalStorage(key, choices);
  changes.emit();
}

export function useMotion(state: DotState) {
  const name = useSyncExternalStore(changes.subscribe, () => choices[state]);
  const options = motions[state];
  return options.find(m => m.name === name) ?? options.find(m => m.name === defaultMotions[state])!;
}

/// The time every mark's animation is aligned to: the document timeline less
/// the time Carbon spent inactive, when CSS holds every mark paused
/// (`data-app-inactive`, activity-dots.css). Marks that ran through a pause
/// all lost the same span, so a mark mounted later lines up with them, and a
/// mark mounted during one waits at the paused instant rather than starting
/// over, so nothing jumps on resume.
export function dotClock() {
  let pausedAt: number | null = null;
  let lost = 0;
  return {
    pause(now: number) { pausedAt ??= now; },
    resume(now: number) {
      if (pausedAt === null) return;
      lost += now - pausedAt;
      pausedAt = null;
    },
    at: (now: number) => (pausedAt ?? now) - lost,
  };
}

const clock = dotClock();
const timeline = () => Number(document.timeline?.currentTime ?? performance.now());
if (typeof document !== "undefined") {
  if (!isAppActive()) clock.pause(timeline());
  onAppActiveChange((active) => (active ? clock.resume(timeline()) : clock.pause(timeline())));
}

/// The time of a mark already mounted running the same animation — same
/// keyframes, duration and delay — for a new one to join exactly. `dotClock`
/// alone drifts from older marks by up to a frame per pause, since CSS holds
/// them a style pass after the clock stops. A mark its own `paused` holds is
/// no reference. `page` is `document.getAnimations()`, read once per mount:
/// it walks every animation on the page.
function siblingTime(animation: Animation, page: Animation[], strip: Element): number | null {
  const name = (animation as CSSAnimation).animationName;
  const timing = animation.effect?.getTiming();
  for (const other of page) {
    const target = (other.effect as KeyframeEffect | null)?.target;
    if (!target || strip.contains(target) || !target.closest(".thread-matrix")) continue;
    if ((other as CSSAnimation).animationName !== name || other.currentTime === null) continue;
    if ((target.closest("svg") as SVGElement | null)?.style.animationPlayState === "paused") continue;
    const theirs = other.effect?.getTiming();
    if (theirs?.duration !== timing?.duration || theirs?.delay !== timing?.delay) continue;
    return Number(other.currentTime);
  }
  return null;
}

export const ActivityDots = memo(function ActivityDots({ state, motion, size = 11, paused, speed = 1, label }: {
  state: DotState; motion: Motion; size?: number; paused?: boolean; speed?: number; label?: string;
}) {
  const strip = useRef<SVGSVGElement>(null);
  const { frames, ms, fade } = motion;
  const duration = ms / speed;
  const rows = fade ? 1 : frames.length;
  // Align the same motion across independently mounted rows and timers.
  useLayoutEffect(() => {
    if (paused) return;
    // `currentTime`, not `startTime`: setting the start time plays an animation
    // CSS holds paused (measured in WebKit), seeking keeps it held.
    const host = strip.current;
    if (!host) return;
    const at = clock.at(timeline());
    const page = document.getAnimations?.() ?? [];
    for (const animation of host.getAnimations({ subtree: true })) {
      animation.currentTime = siblingTime(animation, page, host) ?? at;
    }
  }, [motion, paused, speed]);

  return <span className="thread-matrix" data-motion={motion.name} data-activity={state}
    role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}
    style={{ width: size, height: size }}>
    <svg ref={strip} className={fade ? "dot-trail" : "dot-strip"} viewBox={`0 0 11 ${11 * rows}`} fill="currentColor"
      style={{ height: rows * 100 + "%", animationDuration: duration + "ms",
        animationTimingFunction: "steps(" + rows + ")", animationPlayState: paused ? "paused" : "running" }}>
      {frames.map((frame, i) => {
        const dots = frame.map(cell => <circle key={cell} cx={1 + (cell % 4) * 3}
          cy={1 + Math.floor(cell / 4) * 3 + (fade ? 0 : 11 * i)} r={1} />);
        return fade ? <g key={i} style={{ animationDelay: (i / frames.length - 1) * duration + "ms" }}>{dots}</g> : dots;
      })}
    </svg>
  </span>;
});
