import { useWallpaper } from "@/lib/wallpapers";
import { useBackdrop, useIntensity } from "@/lib/viewPreferences";
import { useEffect, useRef } from "react";
import { useWorkspacePreview } from "@/components/WorkspacePreview";
import { useTheme } from "@/hooks/useTheme";

// A 4×4 Bayer matrix sets the threshold at each pixel, including on animated GIFs.
const thresholds = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const tile = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4">' + thresholds.map((n, i) =>
  `<rect x="${i % 4}" y="${Math.floor(i / 4)}" width="1" height="1" fill="hsl(0 0% ${(n + .5) * 6.25}%)"/>`).join("") + "</svg>";

export default function WorkspaceBackdrop() {
  const wallpaper = useWallpaper();
  const [effect] = useBackdrop();
  const [opacity] = useIntensity();
  const preview = useWorkspacePreview();
  const { theme, resolvedMode, copies, custom } = useTheme();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const node = canvas.current;
    const context = node?.getContext("2d");
    if (!node || !context) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let visible = false;
    let width = 0;
    let height = 0;
    let timer: number | undefined;

    const paint = () => {
      window.clearTimeout(timer);
      if (!width || !height) return;
      const t = motion.matches || effect !== "motion" ? 0 : performance.now() / 1000;
      context.clearRect(0, 0, width, height);
      context.beginPath();
      for (let y = 3, row = 0; y < height; y += 6, row++) {
        const v = y / height;
        const fade = (1 - v) ** 1.35;
        const phase = 3 * v + t * 0.53 + Math.sin(5 * v - t * 0.27);
        for (let x = row % 2 ? 6 : 0; x < width; x += 12) {
          const u = x / width;
          const wave = Math.sin(9 * u + phase)
            + 0.6 * Math.cos(14 * u - 4 * v - t * 0.38);
          const radius = fade * (1.55 + 0.87 * wave);
          if (radius < 0.22) continue;
          context.moveTo(x + radius, y);
          context.arc(x, y, radius, 0, Math.PI * 2);
        }
      }
      context.fill();
      if (effect === "motion" && visible && !document.hidden && !motion.matches) timer = window.setTimeout(paint, 50);
    };

    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      paint();
    });
    const size = new ResizeObserver(([entry]) => {
      ({ width, height } = entry.contentRect);
      const scale = Math.min(window.devicePixelRatio, 2);
      node.width = Math.round(width * scale);
      node.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.fillStyle = getComputedStyle(node).color;
      paint();
    });
    intersection.observe(node);
    size.observe(node);
    motion.addEventListener("change", paint);
    document.addEventListener("visibilitychange", paint);
    return () => {
      window.clearTimeout(timer);
      intersection.disconnect();
      size.disconnect();
      motion.removeEventListener("change", paint);
      document.removeEventListener("visibilitychange", paint);
    };
  }, [theme, resolvedMode, copies, custom, effect, wallpaper]);

  return <>
    {wallpaper && <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden" style={{
      opacity: opacity / 100,
      filter: effect === "dither" ? "grayscale(1) contrast(100)" : undefined,
    }}>
      <img className="size-full object-cover" alt="" src={wallpaper.image}
        style={{ filter: effect === "blur" ? "blur(14px)" : undefined }}/>
      {effect === "dither" && <div className="absolute inset-0 opacity-50"
        style={{ backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(tile)}")` }}/>}
    </div>}
    {effect !== "off" && effect !== "blur" && !(effect === "dither" && wallpaper) && <canvas ref={canvas} aria-hidden
    className="pointer-events-none absolute inset-x-0 top-0 -z-10 w-full text-foreground"
    style={{ opacity: opacity / 100, height: preview ? "58.8%" : "42%" }} />}
  </>;
}
