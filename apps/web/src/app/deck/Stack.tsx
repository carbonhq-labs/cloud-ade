"use client";

import { useLayoutEffect, useRef } from "react";
import { useCopy } from "./copy";
import s from "./slides.module.css";

const W = 944;
const H = 710;
const CX = 400;
const FLOOR = 568;
const RING = 334;
const CORE = 134;
const TAU = Math.PI * 2;

/// The same number for the same seed, so the drawing is the same on every visit.
const noise = (n: number) => { const v = Math.sin(n * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); };

/// A point on the floor plan, seen from above at an angle.
const project = (x: number, z: number, up: number, base: number) => [CX + (x - z) * 0.866, base + (x + z) * 0.42 - up] as const;

const RACKS = Array.from({ length: 25 }, (_, i) => ({
  x: ((i % 5) - 2) * 62, z: (Math.floor(i / 5) - 2) * 62, levels: 2 + Math.floor(noise(i) * 3), seed: noise(i + 40),
}));

const SPHERE = Array.from({ length: 520 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 520;
  return { y, r: Math.sqrt(1 - y * y), a: i * 2.39996 };
});

const PULSES = Array.from({ length: 46 }, (_, i) => ({
  rack: RACKS[Math.floor(noise(i + 90) * RACKS.length)], angle: noise(i + 150) * TAU, start: noise(i + 210), speed: 0.1 + noise(i + 300) * 0.07,
}));

const smooth = (t: number) => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/// Draws one moment: a model on top, the gateway's ring under it, machines
/// below, and the work flowing down through all three.
function paint(ctx: CanvasRenderingContext2D, time: number) {
  const dot = (x: number, y: number, r: number, blue: boolean, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = blue ? "#4c86ff" : "#ffffff";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  };

  for (let i = -9; i <= 9; i++) for (let k = -9; k <= 9; k++) {
    const [x, y] = project(i * 20, k * 20, 0, FLOOR);
    dot(x, y, 1, false, 0.16 * Math.max(0, 1 - Math.hypot(i, k) / 13));
  }
  for (const rack of RACKS) {
    for (let level = 1; level <= rack.levels; level++) for (let c = 0; c < 9; c++) {
      const [x, y] = project(rack.x + ((c % 3) - 1) * 12, rack.z + (Math.floor(c / 3) - 1) * 12, level * 11, FLOOR);
      const lit = Math.sin(time * (1.2 + rack.seed) * 2 + c * 2.1 + level * 1.7 + rack.seed * 20) > 0.93;
      dot(x, y, lit ? 1.9 : 1.5, lit, lit ? 0.95 : level === rack.levels ? 0.8 : 0.2);
    }
  }

  for (let ring = 0; ring < 6; ring++) for (let i = 0; i < 96; i++) {
    const a = (i / 96) * TAU + time * 0.12 * (ring % 2 ? 1 : -1);
    const wave = Math.sin(a * 3 - time * 1.6 + ring * 0.7);
    const r = 118 + ring * 13;
    const [x, y] = [CX + Math.cos(a) * r * 1.22, RING + Math.sin(a) * r * 0.36 - wave * 4];
    dot(x, y, 1.2 + (wave + 1) * 0.45, wave > 0.72, 0.2 + (wave + 1) * 0.3);
  }

  for (const p of SPHERE) {
    const a = p.a + time * 0.35;
    const depth = Math.sin(a) * p.r;
    const beat = Math.sin(p.y * 6 - time * 2.2);
    const size = 90 + beat * 2.5;
    dot(CX + Math.cos(a) * p.r * size, CORE + p.y * size, 0.9 + (depth + 1) * 0.75, beat > 0.8 && depth > 0, 0.12 + (depth + 1) * 0.42);
  }

  for (const pulse of PULSES) {
    const [fx, fy] = project(pulse.rack.x, pulse.rack.z, pulse.rack.levels * 11, FLOOR);
    const gx = CX + Math.cos(pulse.angle) * 150 * 1.22, gy = RING + Math.sin(pulse.angle) * 150 * 0.36;
    for (let tail = 0; tail < 9; tail++) {
      const t = ((pulse.start + time * pulse.speed) % 1) - tail * 0.007;
      if (t < 0) continue;
      const high = t < 0.5;
      const u = smooth(high ? t * 2 : t * 2 - 1);
      const x = high ? mix(CX, gx, u) : mix(gx, fx, u);
      const y = high ? mix(CORE + 70, gy, u) : mix(gy, fy, u);
      dot(x, y, 2.3 - tail * 0.18, true, (1 - tail / 9) * Math.min(1, t * 12, (1 - t) * 8));
    }
  }
  ctx.globalAlpha = 1;
}

/// Carbon's own stack, alive. Still under reduced motion and in print.
export function Stack() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { t } = useCopy();

  useLayoutEffect(() => {
    const host = canvas.current;
    const ctx = host?.getContext("2d");
    if (!host || !ctx) return;
    // Twice the CSS size: the deck scales slides up past 1:1 on large screens.
    const ratio = Math.max(2, devicePixelRatio);
    host.width = W * ratio;
    host.height = H * ratio;
    ctx.scale(ratio, ratio);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      // Every slide stays mounted, so the ones off screen must not cost a frame.
      if (motion.matches || !host.checkVisibility?.({ visibilityProperty: true })) return;
      ctx.clearRect(0, 0, W, H);
      paint(ctx, now / 1000);
    };
    // One moment straight away, for print and reduced motion.
    paint(ctx, 8);
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div className={s.stackArt} role="img" aria-label={t("Carbon's own models send work through its AI gateway to Carbon's own machines", "Les modèles de Carbon envoient le travail aux machines de Carbon par sa passerelle IA")}>
      <canvas ref={canvas} aria-hidden />
      <p style={{ top: CORE }}><strong>{t("Models", "Modèles")}</strong>{t("For coding and design", "Pour le code et le design")}</p>
      <p style={{ top: RING }}><strong>{t("Gateway", "Passerelle")}</strong>{t("Cheaper AI credits", "Crédits IA moins chers")}</p>
      <p style={{ top: FLOOR }}><strong>Infrastructure</strong>{t("Carbon's own machines", "Les machines de Carbon")}</p>
    </div>
  );
}
