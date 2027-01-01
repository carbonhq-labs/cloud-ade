import { useTranslate } from "@/lib/i18n";
import { memo, useLayoutEffect, useRef } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { avatarSeed } from "@/lib/avatarSeed";
import { useTheme } from "@/hooks/useTheme";
import { isAppActive, onAppActiveChange } from "@/lib/appActive";
import { ATOM_COLORS, atomColor, atomLook } from "./looks";
import AtomGlyph from "./AtomGlyph";
import { molecule } from "./molecule";
import type { AtomPresence } from "./types";
import "./AtomAvatar.css";

export const ATOM_PRESENCE_LABEL = {
  idle: "Idle", thinking: "Thinking", working: "Working", waiting: "Waiting for a task to finish",
  blocked: "Blocked · needs your input", done: "Done",
} satisfies Record<AtomPresence, string>;

function savedLook(look: string) {
  const model = atomLook(look);
  const tint = atomColor(look);
  return { model, color: tint && ATOM_COLORS[tint], seed: look === model || tint ? 0 : avatarSeed(look) };
}

export function StillAtomAvatar({ look, size }: { look: string; size: number }) {
  return <AtomGlyph {...savedLook(look)} size={size} />;
}

export default memo(function AtomAvatar({ look, presence, size, railIcon = false }: {
  look: string; presence: AtomPresence; size: number; railIcon?: boolean;
}) {
  const tr = useTranslate();
  const canvas = useRef<HTMLCanvasElement>(null);
  const target = useRef(presence);
  const repaint = useRef<() => void>(undefined);
  const { model, color, seed } = savedLook(look);
  const { resolvedMode } = useTheme();

  useLayoutEffect(() => {
    target.current = presence;
    repaint.current?.();
  }, [presence]);

  useLayoutEffect(() => {
    const host = canvas.current;
    const ctx = host?.getContext("2d");
    if (!host || !ctx) return;
    const paint = molecule(model, seed, target.current, size, color, railIcon || (!!color && resolvedMode === "dark"));
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let visible = true;
    let frame = 0;
    let last = 0;
    let painted: AtomPresence | undefined;

    const draw = (now: number) => {
      frame = 0;
      if (!visible || document.hidden) { last = 0; return; }
      // The first frame is stamped with `performance.now()` and the rest with
      // rAF's frame time, which can be earlier: a negative step ran the
      // thinking lamp's index below zero and the painter threw.
      const dt = last ? Math.max(0, Math.min((now - last) / 1000, 0.05)) : 0;
      const pixels = Math.round(size * devicePixelRatio);
      if (host.width !== pixels || host.height !== pixels) {
        host.width = host.height = pixels;
      }
      ctx.clearRect(0, 0, pixels, pixels);
      // Unfocused, a mount or a presence change still paints, snapped to the
      // new presence, and nothing is scheduled after. Leaving mid-motion
      // freezes the frame where it is rather than snapping. The first frame
      // back steps by zero, since `last` is cleared whenever the loop stops.
      const active = isAppActive();
      const snap = !active && target.current !== painted;
      const moving = paint(ctx, target.current, active ? dt : 0, motion.matches, snap);
      painted = target.current;
      if (moving && active) {
        last = now;
        frame = requestAnimationFrame(draw);
      } else last = 0;
    };
    function wake() {
      if (!frame) frame = requestAnimationFrame(draw);
    }
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; wake(); });
    observer.observe(host);
    motion.addEventListener("change", wake);
    window.addEventListener("resize", wake);
    document.addEventListener("visibilitychange", wake);
    const offActive = onAppActiveChange(wake);
    repaint.current = wake;
    draw(performance.now());
    return () => {
      repaint.current = undefined;
      cancelAnimationFrame(frame);
      observer.disconnect();
      motion.removeEventListener("change", wake);
      window.removeEventListener("resize", wake);
      document.removeEventListener("visibilitychange", wake);
      offActive();
    };
  }, [model, seed, size, color, resolvedMode, railIcon]);

  const icon = (
    <canvas ref={canvas} role={railIcon ? undefined : "img"} aria-hidden={railIcon || undefined}
      aria-label={railIcon ? undefined : tr(ATOM_PRESENCE_LABEL[presence])} data-presence={presence} data-model={model}
      className={color ? "shrink-0" : "atom-avatar shrink-0"} style={{ width: size, height: size }} />
  );
  if (railIcon) return icon;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{icon}</TooltipTrigger>
      <TooltipContent>{tr(ATOM_PRESENCE_LABEL[presence])}</TooltipContent>
    </Tooltip>
  );
});
