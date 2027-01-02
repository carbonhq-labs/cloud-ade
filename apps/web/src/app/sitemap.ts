import { globSync } from "node:fs";
import type { MetadataRoute } from "next";
import { COMPARISONS } from "@/app/compare/comparisons";
import { SITE } from "@/lib/links";

export const dynamic = "force-static";

const unindexedSections = new Set(["preview", "presentation", "evolution", "deck"]);
const routeGroup = /^\([^.)][^)]*\)$/;
const nonPageSegment = /^[\[(_@]/;

export default function sitemap(): MetadataRoute.Sitemap {
  // The homepage serves HTML from route.ts. Other public pages use page files.
  // Comparisons share one dynamic route, which the walk below skips.
  const paths = new Set(["/", ...COMPARISONS.map(({ slug }) => `/compare/${slug}`)]);

  for (const file of globSync("**/page.{js,jsx,ts,tsx}", { cwd: "src/app" })) {
    const route = file.split("/").slice(0, -1).filter((segment) => !routeGroup.test(segment));
    if (unindexedSections.has(route[0]) || route.includes("admin") || route.some((segment) => nonPageSegment.test(segment))) {
      continue;
    }

    paths.add(`/${route.map(encodeURIComponent).join("/")}`);
  }

  return [...paths].sort().map((path) => ({ url: new URL(path, SITE).href }));
}
