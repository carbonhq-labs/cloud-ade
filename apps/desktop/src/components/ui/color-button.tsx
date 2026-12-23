import type { CSSProperties, ReactNode } from "react"
import { Pipette } from "lucide-react"
import {
  ColorPicker,
  ColorPickerArea,
  ColorPickerAreaThumb,
  ColorPickerEyeDropper,
  ColorPickerInput,
  ColorPickerSlider,
  ColorPickerSliderThumb,
} from "@ui-sdk/react/color-picker"

import { buttonVariants } from "@/components/ui/button"
import { inputClassName } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"

const thumb =
  "size-3.5 -translate-1/2 cursor-pointer rounded-full border-2 border-white bg-(--color-picker-color) shadow-[0_0_0_1px_rgb(0_0_0/30%),0_1px_3px_rgb(0_0_0/40%)] outline-none focus-visible:shadow-[0_0_0_1px_rgb(0_0_0/30%),0_0_0_4px_var(--ring)]"

/// A swatch that opens a colour picker. The value goes in and out as `#rrggbb`,
/// and `onChange` runs on every step of a drag, as a native colour field's does.
function ColorButton({
  label,
  value,
  onChange,
  className,
  style,
  children,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  className?: string
  style?: CSSProperties
  children?: ReactNode
}) {
  return (
    <ColorPicker aria-label={label} value={value} onValueChange={(next) => onChange(next)} className="contents">
      <Popover>
        <PopoverTrigger aria-label={label} className={cn("cursor-pointer", className)} style={style}>
          {children}
        </PopoverTrigger>
        <PopoverContent
          aria-label={label}
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 flex w-56 flex-col gap-3 rounded-xl bg-popover p-3 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none backdrop-blur-xl duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none"
        >
          <ColorPickerArea className="relative h-36 w-full cursor-crosshair touch-none rounded-lg bg-(image:--color-area-background)">
            <ColorPickerAreaThumb className={thumb} />
          </ColorPickerArea>
          <ColorPickerSlider channel="hue" className="relative h-2.5 w-full cursor-pointer touch-none rounded-full bg-(image:--color-slider-background)">
            <ColorPickerSliderThumb className={cn("top-1/2", thumb)} />
          </ColorPickerSlider>
          <div className="flex items-center gap-2">
            <ColorPickerInput aria-label="Hex" spellCheck={false} className={cn(inputClassName, "h-7 rounded-md px-2 text-ui tabular-nums md:text-ui")} />
            <ColorPickerEyeDropper
              aria-label="Pick from screen"
              className={cn(buttonVariants({ variant: "outline", size: "icon-sm" }), "shrink-0 data-unsupported:hidden")}
            >
              <Pipette />
            </ColorPickerEyeDropper>
          </div>
        </PopoverContent>
      </Popover>
    </ColorPicker>
  )
}

export { ColorButton }
