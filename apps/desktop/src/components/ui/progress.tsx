import { Progress as ProgressPrimitive, ProgressIndicator, ProgressTrack } from "@ui-sdk/react/progress"

import { cn } from "@/lib/utils"

/// A bar filled as far as `value` is of `max`.
function Progress({ label, value, max, fill = "bg-primary", className }: {
  label: string
  value: number
  max: number
  fill?: string
  className?: string
}) {
  return (
    <ProgressPrimitive aria-label={label} value={value} max={max || 1} className={cn("h-1 w-full", className)}>
      <ProgressTrack className="h-full overflow-hidden rounded-full bg-foreground/15">
        <ProgressIndicator className={cn("h-full transition-[width] duration-150 ease-out motion-reduce:transition-none", fill)} />
      </ProgressTrack>
    </ProgressPrimitive>
  )
}

export { Progress }
