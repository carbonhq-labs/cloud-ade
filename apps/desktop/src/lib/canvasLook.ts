/// The colours of App.css the canvas's frame is drawn in. It is a page of its own, so it cannot
/// read the variables, and its parser knows hex alone.
const LOOK = {
  canvas: "--surface-raised",
  surface: "--surface-card",
  raised: "--surface-raised",
  ink: "--foreground",
  muted: "--muted-foreground",
  border: "--border",
  accent: "--button-primary",
  accentInk: "--button-primary-foreground",
  destructive: "--destructive",
} as const;

/// The theme on screen, as the frame takes it. Painted rather than parsed, since a variable may be
/// oklch or a `color-mix`, and over the background, since some are translucent.
export function canvasLook(): string {
  const root = document.documentElement;
  const probe = document.body.appendChild(document.createElement("span"));
  probe.style.display = "none";
  const pixel = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
  const color = (value: string) => {
    probe.style.color = value;
    return getComputedStyle(probe).color;
  };
  const background = color("var(--background)");
  const hex = (...layers: string[]) => {
    for (const fill of [background, ...layers.map(color)]) {
      pixel.fillStyle = fill;
      pixel.fillRect(0, 0, 1, 1);
    }
    return "#" + [...pixel.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((n) => n.toString(16).padStart(2, "0")).join("");
  };
  const colors = Object.entries(LOOK).map(([key, name]) => [key, hex(`var(${name})`)]);
  // What the app's own sidebar comes to, since the editor's panels stand in its place.
  colors.push(["background", hex("var(--surface-sheet)", "color-mix(in srgb, var(--surface-frame) 50%, transparent)")]);
  probe.remove();
  return JSON.stringify({ dark: root.dataset.mode !== "light", ...Object.fromEntries(colors) });
}
