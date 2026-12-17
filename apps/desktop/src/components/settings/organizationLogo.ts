/// The server's own cap on a logo's data URL; anything larger is refused there too.
export const LOGO_LIMIT = 48 * 1024;
const SIZE = 128;

/// Up to two letters for the logo tile: the first of each of the first two words, "Matthieu's workspace" → "MW".
export function initials(name: string) {
  const letters = name.split(/\s+/).map(word => word.match(/\p{L}|\p{N}/u)?.[0] ?? "").filter(Boolean);
  return letters.slice(0, 2).join("").toUpperCase() || "?";
}

/// Draws any image the webview can decode onto a 128px square, cropped to cover, and returns the smallest encoding
/// under the cap. Rasterizing is the point: an uploaded SVG never reaches another member's viewer, scripts and all.
export async function rasterLogo(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw new Error("Couldn’t read that image."); });
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Couldn’t read that image.");
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, SIZE, SIZE);
    for (const [type, quality] of [["image/png", undefined], ["image/webp", 0.9], ["image/jpeg", 0.85]] as const) {
      const data = canvas.toDataURL(type, quality);
      // A webview that can't encode a type answers PNG instead, which the first pass already measured.
      if (data.startsWith("data:" + type) && data.length <= LOGO_LIMIT) return data;
    }
    throw new Error("That image is too detailed. Try a simpler one.");
  } finally {
    URL.revokeObjectURL(url);
  }
}
