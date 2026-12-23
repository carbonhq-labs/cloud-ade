import type { ReactNode, Ref } from "react"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible"

import { cn } from "@/lib/utils"

/// A line that opens what is under it, as `<details>` did: closed content stays
/// mounted, so fields in it keep their text and still submit. `plain` leaves out
/// the triangle, for a summary drawing a mark of its own. `aside` holds a control
/// on the same line, since the summary is a button and cannot hold another.
function Fold({
  summary,
  summaryClassName,
  plain,
  aside,
  children,
  onOpenChange,
  ...props
}: {
  summary: ReactNode
  summaryClassName?: string
  plain?: boolean
  aside?: ReactNode
  children: ReactNode
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  ref?: Ref<HTMLDivElement>
  "data-setting"?: string
}) {
  const trigger = (
    <CollapsibleTrigger className={cn("text-left", plain ? cn("w-full", summaryClassName) : "group/fold block w-full min-w-0")}>
      {plain ? summary : (
        <span className={cn("[display:list-item] [list-style:inside_disclosure-closed] group-data-open/fold:[list-style:inside_disclosure-open]", summaryClassName)}>
          {summary}
        </span>
      )}
    </CollapsibleTrigger>
  )
  return (
    <Collapsible onOpenChange={(open) => onOpenChange?.(open)} {...props}>
      {aside ? <div className="flex items-center">{trigger}{aside}</div> : trigger}
      <CollapsiblePanel keepMounted>{children}</CollapsiblePanel>
    </Collapsible>
  )
}

export { Fold }
