import neon from "@/assets/integrations/neon.svg";
import ramp from "@/assets/integrations/ramp.svg";
import { cn } from "@/lib/utils";

/// Marks in their brand's own colours, from Lobe Icons, as `<id>.svg`.
const FILES = import.meta.glob<string>("@/assets/providers/*.svg", { eager: true, query: "?url", import: "default" });
const LOGOS: Record<string, string> = { neon, ramp };
for (const [path, url] of Object.entries(FILES)) LOGOS[path.split("/").pop()!.replace(".svg", "")] = url;

/// Brands whose mark is black alone. An `<img>` takes no `currentColor`.
const BLACK = ["baseten", "glm"];

export const hasLogo = (id: string) => Object.hasOwn(LOGOS, id);

export default function ProviderLogo({ id, className }: { id: string; className?: string }) {
  const dark = LOGOS[`${id}-dark`];
  const size = cn("size-4 shrink-0 object-contain", className);
  return <>
    <img src={LOGOS[id]} alt="" draggable={false} className={cn(size, dark && "dark:hidden", BLACK.includes(id) && "dark:invert")} />
    {dark && <img src={dark} alt="" draggable={false} className={cn(size, "hidden dark:block")} />}
  </>;
}
