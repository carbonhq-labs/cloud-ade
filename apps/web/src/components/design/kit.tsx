import type { CSSProperties, ReactNode } from "react";
import { ArrowUp, Frame, Hand, MessageSquare, MousePointer2, Pencil, Square, Type } from "lucide-react";

/// Drawn pieces of the desktop Canvas editor, shared by the three Design
/// workspace pages. Each mirrors a real surface in `apps/desktop/src/components/canvases`:
/// labels, tool keys, inspector sections and token kinds are the app's own, so
/// a picture here never shows a control the app lacks.

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/// The canvas markup ink, `CanvasMarkup`'s own blue.
export const INK = "#168bf0";

export const TOOLS = [
  { name: "Select", key: "V", icon: MousePointer2 },
  { name: "Hand", key: "H", icon: Hand },
  { name: "Frame", key: "F", icon: Frame },
  { name: "Rectangle", key: "R", icon: Square },
  { name: "Text", key: "T", icon: Type },
  { name: "Pen", key: "P", icon: Pencil },
  { name: "Comment", key: "C", icon: MessageSquare },
] as const;
export type ToolName = (typeof TOOLS)[number]["name"];

/// What a drawn design is painted with. The token sets on the Canvas page swap these.
export type Look = {
  bg: string;
  surface: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
  accentInk: string;
  radius: number;
  font: string;
  thumbs: [string, string, string];
};

export const LOOK: Look = {
  bg: "#FBFAF7",
  surface: "#FFFFFF",
  ink: "#16140F",
  muted: "#7A756B",
  line: "#ECE8DF",
  accent: "#16140F",
  accentInk: "#FFFFFF",
  radius: 12,
  font: "var(--font-sans)",
  thumbs: ["#E9D8B8", "#C9D7CF", "#D9CFE6"],
};

/// The floating tool bar, bottom centre of the board. Select and Hand split from the drawing tools.
export function Toolbar({ active = "Select", className, onPick, children }: { active?: ToolName | null; className?: string; onPick?: (t: ToolName) => void; children?: ReactNode }) {
  return (
    <div
      role={onPick ? "toolbar" : undefined}
      aria-label={onPick ? "Canvas tools" : undefined}
      className={cx(!className?.includes("absolute") && "relative", "flex items-center gap-0.5 rounded-lg border border-hairline bg-popover p-1 shadow-[0_8px_24px_-8px_#00000066,0_0_0_1px_#0000000a]", className)}
    >
      {children}
      {TOOLS.map(({ name, key, icon: Icon }, i) => {
        const on = name === active;
        const look = cx(
          "relative flex size-8 items-center justify-center rounded-md text-muted-foreground",
          i === 2 && "ml-[13px] before:absolute before:-left-2 before:h-4 before:border-l before:border-hairline",
          on && "bg-foreground/10 text-foreground",
        );
        return onPick ? (
          <button
            key={name}
            type="button"
            aria-pressed={on}
            aria-label={`${name} (${key})`}
            onClick={() => onPick(name)}
            className={cx(look, "cursor-pointer hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring")}
          >
            <Icon className="size-[18px]" />
          </button>
        ) : (
          <span key={name} className={look}>
            <Icon className="size-[18px]" />
          </span>
        );
      })}
    </div>
  );
}

/// A layer under the Select tool: hairline outline, four handles, its size beneath.
export function Selected({ size, children, className }: { size?: string; children: ReactNode; className?: string }) {
  const handle = "absolute size-[7px] border border-[#4b93ff] bg-white";
  return (
    <div className={cx("relative", className)}>
      {children}
      <div className="pointer-events-none absolute -inset-[3px] border border-[#4b93ff] bg-[#4b93ff14]">
        <i className={cx(handle, "-top-1 -left-1")} />
        <i className={cx(handle, "-top-1 -right-1")} />
        <i className={cx(handle, "-bottom-1 -left-1")} />
        <i className={cx(handle, "-right-1 -bottom-1")} />
        {size && (
          <span className="absolute -bottom-6 left-1/2 -translate-x-1/2 rounded-[3px] bg-[#2166ba] px-1.5 py-px font-mono text-[10px] leading-4 whitespace-nowrap text-white">{size}</span>
        )}
      </div>
    </div>
  );
}

/// The frame's name above its top-left corner, as the board labels it.
export function FrameLabel({ children }: { children: ReactNode }) {
  return <span className="mb-1.5 block text-[11px] leading-none text-muted-foreground">{children}</span>;
}

/// Phone designs are laid out once at this size and scaled to the width asked
/// for, so their type and spacing keep their proportions at any size.
const DESIGN_W = 300;
const DESIGN_H = 580;

function Scaled({ width, className, children }: { width: number; className?: string; children: ReactNode }) {
  const k = width / DESIGN_W;
  return (
    <div style={{ width, height: DESIGN_H * k }} className={cx("relative shrink-0", className)}>
      <div style={{ transform: `scale(${k})`, transformOrigin: "top left" }} className="absolute top-0 left-0">{children}</div>
    </div>
  );
}

/// A checkout screen drawn as a design on the board. `look` paints it; `select`
/// puts the Pay button under the Select tool.
export function Checkout({ look = LOOK, select = false, width = 300, className, pay: paySlot }: { look?: Look; select?: boolean; width?: number; className?: string; pay?: ReactNode }) {
  const r = look.radius;
  const pay = (
    <div
      style={{ background: look.accent, color: look.accentInk, borderRadius: r }}
      className="flex h-11 items-center justify-center text-[14px] font-semibold transition-[background-color,border-radius] duration-500"
    >
      Pay $86.00
    </div>
  );
  return (
    <Scaled width={width} className={className}>
    <div
      style={{ width: DESIGN_W, height: DESIGN_H, background: look.bg, color: look.ink, fontFamily: look.font }}
      className="flex flex-col px-5 pt-6 pb-5 shadow-[0_1px_3px_#00000026] transition-[background-color,color] duration-500"
    >
      <div className="flex items-center justify-between text-[11px] font-semibold" style={{ color: look.ink }}>
        <span>9:41</span>
        <span className="flex gap-1"><i className="h-2 w-3 rounded-[2px] bg-current opacity-80" /><i className="h-2 w-4 rounded-[2px] bg-current" /></span>
      </div>
      <div className="mt-6 text-[22px] leading-7 font-semibold tracking-[-0.02em]">Checkout</div>
      <div className="mt-1 text-[12px]" style={{ color: look.muted }}>3 items · Ships Tuesday</div>
      <div className="mt-5 flex flex-col gap-3">
        {[
          ["Linen overshirt", "$48.00"],
          ["Canvas tote", "$22.00"],
          ["Wool socks", "$16.00"],
        ].map(([n, p], i) => (
          <div key={n} style={{ background: look.surface, borderRadius: r, borderColor: look.line }} className="flex items-center gap-3 border p-2.5 transition-[background-color,border-radius] duration-500">
            <i style={{ background: look.thumbs[i], borderRadius: Math.max(4, r - 4) }} className="size-10 shrink-0 transition-[background-color,border-radius] duration-500" />
            <span className="flex-1 text-[13px] font-medium">{n}</span>
            <span className="text-[13px]" style={{ color: look.muted }}>{p}</span>
          </div>
        ))}
      </div>
      <div className="mt-5 flex flex-col gap-1.5 border-t pt-4 text-[12px]" style={{ borderColor: look.line, color: look.muted }}>
        <span className="flex justify-between"><span>Subtotal</span><span>$86.00</span></span>
        <span className="flex justify-between"><span>Shipping</span><span>Free</span></span>
        <span className="flex justify-between text-[14px] font-semibold" style={{ color: look.ink }}><span>Total</span><span>$86.00</span></span>
      </div>
      <div className="mt-auto pt-5">{paySlot ?? (select ? <Selected size="345 × 44">{pay}</Selected> : pay)}</div>
    </div>
    </Scaled>
  );
}

/// One inspector field: a small label over a value well.
export function Well({ label, value, token, swatch }: { label?: string; value: string; token?: string; swatch?: string }) {
  return (
    <span className="flex min-w-0 flex-col gap-1">
      {label && <span className="text-[11px] text-muted-foreground">{label}</span>}
      <span className="flex h-7 min-w-0 items-center gap-1.5 rounded-md bg-foreground/6 px-2 text-[12px]">
        {swatch && <i className="size-3.5 shrink-0 rounded-[3px] ring-1 ring-foreground/15" style={{ background: swatch }} />}
        {token ? (
          <span className="truncate rounded-[4px] bg-[#4b93ff26] px-1.5 text-[11px] leading-[18px] text-[#7fb2ff] light:text-[#2166ba]">{token}</span>
        ) : (
          <span className="truncate">{value}</span>
        )}
      </span>
    </span>
  );
}

/// A numbered comment pin.
export function Pin({ n, className, style }: { n: number; className?: string; style?: CSSProperties }) {
  return (
    <span
      style={{ background: INK, ...style }}
      className={cx("flex size-7 items-center justify-center rounded-full rounded-bl-none text-[12px] font-semibold text-white shadow-[0_2px_8px_#168bf066,0_0_0_2px_#fff]", className)}
    >
      {n}
    </span>
  );
}

/// The comment box beside a pin, as it reads before sending.
export function CommentBox({ text, to = "Canvas chat", className, style }: { text: string; to?: string; className?: string; style?: CSSProperties }) {
  return (
    <div style={style} className={cx("w-[270px] rounded-lg border border-hairline bg-popover p-2 shadow-[0_12px_32px_-12px_#00000080]", className)}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-[13px] leading-5 text-foreground">{text}</span>
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <ArrowUp className="size-4" />
        </span>
      </div>
      <small className="mt-1 block text-[11px] text-muted-foreground">To {to}</small>
    </div>
  );
}

