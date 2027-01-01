import { useTranslate } from "@/lib/i18n";
import { useEffect, useState } from "react";

import { readCodes, type LoginCode } from "@/lib/vault";

/// Every login's code, asked for again as the first of them runs out.
export function useCodes(wanted: boolean, revision: unknown) {
  const [codes, setCodes] = useState<{ at: number; by: Map<string, LoginCode> } | null>(null);
  useEffect(() => {
    if (!wanted) return setCodes(null);
    let left = false;
    let next: ReturnType<typeof setTimeout>;
    const read = () => void readCodes()
      .then((list) => {
        if (left) return;
        setCodes({ at: Date.now(), by: new Map(list.map((code) => [code.id, code])) });
        if (list.length) next = setTimeout(read, Math.min(...list.map((code) => code.left)) * 1000 + 50);
      })
      .catch(() => !left && setCodes(null));
    read();
    return () => {
      left = true;
      clearTimeout(next);
    };
  }, [wanted, revision]);
  return codes;
}

export function groupedCode(code: string) {
  const half = Math.ceil(code.length / 2);
  return `${code.slice(0, half)} ${code.slice(half)}`;
}

/// How long a code still holds, as a ring running out.
export function CodeRing({ code, at }: { code: LoginCode; at: number }) {
  const tr = useTranslate();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  const left = Math.max(0, Math.ceil(code.left - (now - at) / 1000));
  return (
    <span
      role="img"
      aria-label={tr("{{0}} seconds left", left)}
      className={left <= 5 ? "size-4 shrink-0 rounded-full text-destructive" : "size-4 shrink-0 rounded-full text-primary"}
      style={{
        background: `conic-gradient(currentColor ${(left / code.period) * 100}%, color-mix(in srgb, currentColor 22%, transparent) 0)`,
        maskImage: "radial-gradient(transparent 5px, black 5.5px)",
      }}
    />
  );
}
