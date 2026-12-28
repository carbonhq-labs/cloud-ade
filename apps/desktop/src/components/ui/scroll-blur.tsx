import { type ReactNode, useLayoutEffect, useRef } from "react";

import { cn } from "@/lib/utils";

const EDGE_PX = 40;

/// A scrolling column whose top and bottom edges blur and fade while more rows
/// are hidden past them. Give it a max height; a list that fits shows neither.
export default function ScrollBlur({ className, children }: { className?: string; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);

  // Written straight to the element: each edge grows with the distance
  // scrolled, and a render per scroll frame would redraw every row.
  const measure = () => {
    const el = scroller.current;
    if (!el) return;
    const strength = (hidden: number) => String(Math.min(1, Math.max(0, hidden) / EDGE_PX));
    frame.current?.style.setProperty("--above", strength(el.scrollTop));
    frame.current?.style.setProperty("--below", strength(el.scrollHeight - el.scrollTop - el.clientHeight));
  };

  // The content is watched too: rows come and go without the box resizing.
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    if (scroller.current) observer.observe(scroller.current);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={frame} className="relative">
      <div
        ref={scroller}
        onScroll={measure}
        className={cn(
          // The scroll padding keeps a row reached by Tab clear of the blur.
          "scrollbar-none scroll-py-10 overflow-y-auto",
          "[mask-image:linear-gradient(to_bottom,transparent,black_calc(var(--above,0)*2.5rem),black_calc(100%-var(--below,0)*2.5rem),transparent)]",
          className,
        )}
      >
        <div ref={content}>{children}</div>
      </div>
      <div
        aria-hidden
        data-edge="top"
        className="pointer-events-none absolute inset-x-0 top-0 h-10 opacity-(--above) backdrop-blur-[3px] [mask-image:linear-gradient(to_bottom,black_40%,transparent)]"
      />
      <div
        aria-hidden
        data-edge="bottom"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-10 opacity-(--below) backdrop-blur-[3px] [mask-image:linear-gradient(to_top,black_40%,transparent)]"
      />
    </div>
  );
}
