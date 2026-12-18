import type { ResolvedMode, ThemeName } from "./theme";

export const colorFields = {
  accent: "Accent", background: "Background", foreground: "Foreground",
  card: "Card", secondary: "Secondary text", border: "Border", link: "Links",
  success: "Success", error: "Error",
};
export type ColorField = keyof typeof colorFields;
export type Palette = Record<ColorField, string>;
export type Copies = Partial<Record<ThemeName, Partial<Record<ResolvedMode, Partial<Palette>>>>>;
export const hex = /^#[\da-f]{6}$/i;

function mix(a: string, b: string, amount: number) {
  return "#" + [1, 3, 5].map(i => {
    const channel = (s: string) => parseInt(s.slice(i, i + 2), 16);
    return Math.round(channel(a) * (1 - amount) + channel(b) * amount).toString(16).padStart(2, "0");
  }).join("");
}

function pair(dark: string[], light = ["#f1f1f3", "#202023", "#3457df"]) {
  const colors = ([background, foreground, accent, card, secondary]: string[], dark: boolean): Palette => ({
    accent, background, foreground,
    card: card ?? (dark ? mix(background, foreground, .078) : "#ffffff"),
    secondary: secondary ?? mix(background, foreground, .6),
    border: mix(background, foreground, .16),
    link: dark ? "#89b4fa" : "#2558c2",
    success: dark ? "#60b65b" : "#238331", error: dark ? "#e46b64" : "#c5433a",
  });
  return { dark: colors(dark, true), light: colors(light, false) };
}

export const palettes: Record<ThemeName, Record<ResolvedMode, Palette>> = {
  default: pair(["#0a0a0a", "#fafafa", "#458ff2", "#1c1c1d", "#99999a"], ["#eef4fc", "#171b20", "#2187e6", "#fafcff"]),
  capy: pair(["#09090a", "#ebebec", "#456af6", "#1b1b1c", "#99999a"]),
  absolutely: pair(["#252523", "#f2eee9", "#e57c60"], ["#f4f1ec", "#332e29", "#bc5232"]),
  oled: pair(["#000000", "#ebebec", "#6992ff", "#0c0c0c"], ["#ffffff", "#101010", "#285ce0", "#f5f5f5"]),
  catppuccin: pair(["#181825", "#cdd6f4", "#cba6f7", "#313244", "#a6adc8"], ["#e6e9ef", "#4c4f69", "#8839ef", "#eff1f5", "#6c6f85"]),
  codex: pair(["#101010", "#ececec", "#0074cc"], ["#f7f7f7", "#202020", "#0068bd"]),
  evernight: pair(["#040103", "#f4dce4", "#e8758d"], ["#fff3f6", "#39212c", "#bf3e66"]),
  everforest: pair(["#242c30", "#d3c6aa", "#a7c080"], ["#f3efdf", "#46534e", "#54762d"]),
  firecrawl: pair(["#161616", "#f4f4f4", "#fa6317"], ["#faf8f6", "#242221", "#cc4705"]),
  github: pair(["#0d1117", "#e6edf3", "#58a6ff"], ["#f6f8fa", "#1f2328", "#0969da"]),
  gruvbox: pair(["#1d2021", "#ebdbb2", "#458588", "#32302f", "#a89984"], ["#fbf1c7", "#3c3836", "#076678", "#f9f5d7", "#7c6f64"]),
  hub: pair(["#000000", "#eaeaea", "#ff9900", "#090909"], ["#fff9ed", "#27251e", "#ad6000"]),
  linear: pair(["#080a0e", "#ededf0", "#626cc9"], ["#f5f5f9", "#22232a", "#525dc4"]),
  notion: pair(["#151515", "#e6e6e6", "#3285d4"], ["#faf9f7", "#37352f", "#2375b7"]),
  one: pair(["#21252b", "#abb2bf", "#828894"], ["#f1f3f5", "#383a42", "#4078f2"]),
  "one-dark-pro": pair(["#1e2227", "#d7dae0", "#61afef", "#323842", "#9da5b4"]),
  cobalt2: pair(["#193549", "#ffffff", "#ffc600", "#1f4662", "#aaaaaa"]),
};

export function palette(name: ThemeName, mode: ResolvedMode, copies?: Copies): Palette {
  return { ...palettes[name][mode], ...copies?.[name]?.[mode] };
}

export function cleanCopies(raw: unknown): Copies {
  const result: Copies = {};
  if (!raw || typeof raw !== "object") return result;
  for (const name of Object.keys(palettes) as ThemeName[]) {
    for (const mode of ["light", "dark"] as const) {
      const values = (raw as Copies)[name]?.[mode];
      if (!values) continue;
      for (const field of Object.keys(colorFields) as ColorField[]) {
        const value = values[field];
        if (typeof value !== "string" || !hex.test(value)) continue;
        const copy = result[name] ??= {};
        (copy[mode] ??= {})[field] = value;
      }
    }
  }
  return result;
}

const tokens = {
  accent: "--primary", background: "--background", foreground: "--foreground", card: "--surface-card",
  secondary: "--muted-foreground", border: "--border", link: "--accent-mention", success: "--accent-add", error: "--destructive",
};

export function paintPalette(el: HTMLElement, colors: Palette) {
  for (const field of Object.keys(tokens) as ColorField[]) el.style.setProperty(tokens[field], colors[field]);
  const { background, foreground, accent } = colors;
  const [r, g, b] = [1, 3, 5].map(i => parseInt(accent.slice(i, i + 2), 16));
  const ink = r * .299 + g * .587 + b * .114 > 148 ? "#101010" : "#ffffff";
  const values = {
    "--primary-foreground": ink, "--button-primary": accent, "--button-primary-foreground": ink,
    "--ring": accent, "--surface-raised": mix(background, foreground, .045),
    "--muted": mix(background, foreground, .13), "--hairline-strong": colors.border,
    "--hairline": mix(background, colors.border, .64),
    "--veil-card": "color-mix(in srgb, var(--surface-card) 70%, transparent)",
  };
  for (const [key, value] of Object.entries(values)) el.style.setProperty(key, value);
}
