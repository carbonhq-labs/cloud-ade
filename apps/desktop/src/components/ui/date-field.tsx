import { useRef, useState } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import {
  CalendarDay,
  CalendarGrid,
  CalendarHeading,
  CalendarNext,
  CalendarPrevious,
  CalendarWeekday,
  CalendarWeekdays,
  CalendarWeeks,
  DatePicker,
  DatePickerContent,
  DatePickerInput,
} from "@ui-sdk/react/date-picker"
import { TimeInput, TimeInputSegment } from "@ui-sdk/react/time-input"

import { buttonVariants } from "@/components/ui/button"
import { inputClassName } from "@/components/ui/input"
import { popupContainer } from "@/components/ui/layer"
import { cn } from "@/lib/utils"

// The page's own language is always English; a native field followed the reader's.
const locale = typeof navigator === "undefined" ? undefined : navigator.language

type FieldProps = {
  label: string
  value?: string | null
  defaultValue?: string | null
  onChange?: (value: string) => void
  name?: string
  min?: string
  max?: string
  required?: boolean
  disabled?: boolean
  className?: string
}

const step = cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "text-muted-foreground")

/// A date as `2026-12-23`, or `""` while empty. Typed, or picked from the
/// calendar a click or Alt+Down opens; it draws no button for it, as WebKit's
/// own field never did.
function DateField({ label, value, defaultValue, onChange, className, ...props }: FieldProps) {
  const field = useRef<HTMLInputElement>(null)
  const calendar = useRef<HTMLDivElement>(null)
  const clicked = useRef(false)
  const [open, setOpen] = useState(false)
  return (
    <DatePicker
      locale={locale}
      container={popupContainer}
      open={open}
      onOpenChange={(next, { reason }) => {
        // Going back to the text is not leaving the picker.
        if (reason === "focus-out" && document.activeElement === field.current) return
        setOpen(next)
      }}
      value={value === undefined ? undefined : value || null}
      defaultValue={defaultValue || null}
      onValueChange={(next) => onChange?.(typeof next === "string" ? next : "")}
      {...props}
    >
      <DatePickerInput
        ref={field}
        aria-label={label}
        onClick={() => {
          clicked.current = !open
          setOpen(true)
        }}
        onBlur={({ relatedTarget }) => {
          if (relatedTarget && !calendar.current?.contains(relatedTarget)) setOpen(false)
        }}
        className={cn("tabular-nums placeholder:text-muted-foreground", className ?? inputClassName)}
      />
      <DatePickerContent
        ref={calendar}
        align="start"
        sideOffset={6}
        collisionPadding={8}
        aria-label={label}
        // Opening moves focus into the calendar. A click was on the text, which
        // goes on being typed in; Alt+Down asked for the calendar.
        onFocusCapture={() => {
          if (clicked.current) setTimeout(() => field.current?.focus())
          clicked.current = false
        }}
        className="z-50 w-max rounded-xl bg-popover p-2 text-ui text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none backdrop-blur-xl duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none"
      >
        <div className="flex items-center justify-between pb-1">
          <CalendarPrevious className={step}><ChevronLeft /></CalendarPrevious>
          <CalendarHeading className="font-medium" />
          <CalendarNext className={step}><ChevronRight /></CalendarNext>
        </div>
        <CalendarGrid className="border-collapse">
          <CalendarWeekdays>
            {(index) => <CalendarWeekday index={index} className="size-8 text-xs font-normal text-muted-foreground" />}
          </CalendarWeekdays>
          <CalendarWeeks>
            {(cell) => (
              <CalendarDay
                value={cell.date}
                className="size-8 cursor-pointer rounded-md text-center tabular-nums outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-disabled:cursor-default data-disabled:opacity-40 data-outside:text-muted-foreground/60 aria-selected:bg-primary aria-selected:text-primary-foreground data-today:font-semibold data-unavailable:cursor-default data-unavailable:opacity-40"
              />
            )}
          </CalendarWeeks>
        </CalendarGrid>
      </DatePickerContent>
    </DatePicker>
  )
}

/// A time of day typed in parts, as 24-hour `14:30`, or `""` while a part is empty.
function TimeField({ label, value, defaultValue, onChange, className, ...props }: FieldProps) {
  return (
    <TimeInput
      aria-label={label}
      locale={locale}
      value={value === undefined ? undefined : value || null}
      defaultValue={defaultValue}
      onValueChange={(next) => onChange?.(next ?? "")}
      className={cn("inline-flex cursor-text items-center tabular-nums focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50", className ?? inputClassName)}
      {...props}
    >
      {({ segments }) => segments.map((segment) => (
        <TimeInputSegment
          key={segment.key}
          segment={segment}
          className={segment.editable
            ? "field-sizing-content min-w-[2ch] rounded-sm bg-transparent text-center caret-transparent outline-none placeholder:text-muted-foreground focus:bg-primary focus:text-primary-foreground"
            : "whitespace-pre"}
        />
      ))}
    </TimeInput>
  )
}

export { DateField, TimeField }
