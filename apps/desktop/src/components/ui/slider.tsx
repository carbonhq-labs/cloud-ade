import {
  Slider as SliderPrimitive,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
} from "@ui-sdk/react/slider"

import { cn } from "@/lib/utils"

/// One value on a track. `fill` colours the track up to the knob.
function Slider({
  label,
  value,
  onChange,
  fill = "bg-[#007aff] dark:bg-[#0a84ff]",
  track = "bg-foreground/15",
  className,
  ...props
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min: number
  max: number
  step?: number
  fill?: string
  track?: string
  className?: string
}) {
  return (
    <SliderPrimitive value={value} onValueChange={(next: number) => onChange(next)} className={cn("w-32", className)} {...props}>
      <SliderControl className="relative flex h-4 w-full cursor-pointer touch-none items-center select-none">
        <SliderTrack className={cn("relative h-1 w-full rounded-full", track)}>
          <SliderIndicator className={cn("absolute h-full rounded-full", fill)} />
          <SliderThumb aria-label={label} className="absolute top-1/2 size-3.5 -translate-1/2 rounded-full bg-white shadow-[0_0_0_.5px_rgb(0_0_0/25%),0_1px_2px_rgb(0_0_0/30%)] outline-none has-focus-visible:ring-3 has-focus-visible:ring-ring/50" />
        </SliderTrack>
      </SliderControl>
    </SliderPrimitive>
  )
}

export { Slider }
