"use client";

import Link from "next/link";
import { useEffect } from "react";

/// Hands off to the app once, then leaves the buttons for a second try.
export function OpenInApp({ href }: { href: string }) {
  useEffect(() => {
    window.location.href = href;
  }, [href]);
  return (
    <div className="mt-8 flex flex-wrap gap-3">
      <a
        href={href}
        className="rounded-full bg-white px-4 py-2 text-[14px] text-black light:bg-black light:text-white"
      >
        Open in Carbon
      </a>
      <Link
        href="/download"
        className="rounded-full px-4 py-2 text-[14px] text-white/70 ring-1 ring-white/20 light:text-black/70 light:ring-black/20"
      >
        Download Carbon
      </Link>
    </div>
  );
}
