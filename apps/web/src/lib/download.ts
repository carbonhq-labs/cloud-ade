import { CLOUD_ADE_REPO } from "@/lib/links";

const STABLE_MANIFEST = "https://carbonhq-labs.github.io/cloud-ade/stable.json";
const MACOS_FALLBACK = `${CLOUD_ADE_REPO}/releases/download/v0.1.6/Carbon_0.1.6_universal.dmg`;

/// Keep a known stable installer available if Pages or GitHub is unreachable.
export async function macosDownload(): Promise<string> {
  return (await stableDownload()) ?? MACOS_FALLBACK;
}

/// The stable manifest selects the desktop release independently of CLI tags.
async function stableDownload(): Promise<string | null> {
  const options = { next: { revalidate: 60 } };

  try {
    const manifest = await fetch(STABLE_MANIFEST, { ...options, signal: AbortSignal.timeout(5000) });
    if (!manifest.ok) return null;
    const { version } = await manifest.json();
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return null;

    const mirror = process.env.DOWNLOADS_URL?.replace(/\/$/, "");
    if (mirror) return `${mirror}/Carbon_universal.dmg`;

    const repo = new URL(CLOUD_ADE_REPO).pathname.slice(1);
    const release = await fetch(`https://api.github.com/repos/${repo}/releases/tags/v${version}`, {
      ...options,
      signal: AbortSignal.timeout(5000),
    });
    if (!release.ok) return null;
    const { assets } = await release.json() as {
      assets: { name: string; browser_download_url: string }[];
    };
    return assets.find((asset) => asset.name.endsWith("_universal.dmg"))?.browser_download_url ?? null;
  } catch {
    return null;
  }
}

const WINDOWS_BETA = "https://github.com/matthieu-pm/carbonhq/releases/download/windows-v0.33.7-beta.1";

/// The stable manifest's Windows installer, or the last beta from the previous repository
/// until a release carries one.
export async function windowsDownload(): Promise<{ installer: string; checksum: string }> {
  const beta = { installer: `${WINDOWS_BETA}/Carbon_0.33.7_x64-setup.exe`, checksum: `${WINDOWS_BETA}/SHA256SUMS` };
  try {
    const manifest = await fetch(STABLE_MANIFEST, { next: { revalidate: 60 }, signal: AbortSignal.timeout(5000) });
    if (!manifest.ok) return beta;
    const { version, platforms } = await manifest.json();
    const url = platforms?.["windows-x86_64-nsis"]?.url;
    const expected = `${CLOUD_ADE_REPO}/releases/download/v${version}/Carbon_${version}_x64-setup.exe`;
    return url === expected ? { installer: url, checksum: `${url}.sha256` } : beta;
  } catch {
    return beta;
  }
}
