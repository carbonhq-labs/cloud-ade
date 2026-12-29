const FILES = import.meta.glob<string>("./logos/*.webp", { eager: true, query: "?url", import: "default" });

/// An app's logo in its own colors. `dark` is there only for a logo that a dark page would swallow.
export function logoOf(id: string): { light: string; dark?: string } | null {
  const light = FILES[`./logos/${id}.webp`];
  return light ? { light, dark: FILES[`./logos/${id}-dark.webp`] } : null;
}

/// Where a site keeps its icon, likeliest place first. Only the site itself is asked, never an icon service.
export function siteIcons(address: string): string[] {
  const host = address.split("/")[0];
  return [`https://${host}/favicon.ico`, `https://${host}/apple-touch-icon.png`];
}
