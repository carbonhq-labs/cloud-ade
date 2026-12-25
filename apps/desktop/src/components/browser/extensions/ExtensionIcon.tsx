import { Puzzle } from "lucide-react";

import { cn } from "@/lib/utils";

/// An extension's icon, from its own package.
export default function ExtensionIcon({ src, className }: { src: string | null; className?: string }) {
  return src
    ? <img src={src} alt="" className={cn("size-5 shrink-0 object-contain", className)} />
    : <Puzzle aria-hidden className={cn("size-5 shrink-0 text-muted-foreground", className)} />;
}
