import { useEffect, useState } from "react";

import { useKnownFavicon } from "@/lib/browser";
import { siteName, type SavedLogin } from "@/lib/passwords";
import { cn } from "@/lib/utils";

/// A site's icon on a tile, or its first letter. Only an icon the site already
/// gave Carbon: asking each site for one would tell them all the vault opened.
export default function SiteIcon({ login, className }: { login: SavedLogin; className?: string }) {
  const known = useKnownFavicon(login.origin);
  const src = known ?? login.icon;
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  return (
    <span
      aria-hidden
      className={cn("grid shrink-0 place-items-center overflow-hidden rounded-lg bg-foreground/8 font-medium text-muted-foreground select-none", className)}
    >
      {src && !broken ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          className="size-[62%] rounded-[22%] object-contain"
          onError={() => setBroken(true)}
          onLoad={(e) => e.currentTarget.naturalWidth === 0 && setBroken(true)}
        />
      ) : siteName(login.origin).replace(/^www\./, "").charAt(0).toUpperCase()}
    </span>
  );
}
