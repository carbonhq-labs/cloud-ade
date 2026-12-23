import * as React from "react"
import { CheckIcon } from "lucide-react"
import { Checkbox } from "@ui-sdk/react/checkbox"
import { renderElement } from "@ui-sdk/react/primitive"
import { Progress } from "@ui-sdk/react/progress"
import { Radio, RadioGroup } from "@ui-sdk/react/radio"

import { TextareaBase } from "@/components/ui/input"
import { cn } from "@/lib/utils"

function QuestionnaireProgress({ current, total }: { current: number; total: number }) {
  const text = `Question ${current} of ${total}`
  return (
    <Progress
      aria-label="Questionnaire progress"
      aria-live="polite"
      min={1}
      max={total}
      value={current}
      getValueLabel={() => text}
      className="min-h-[1lh] w-fit min-w-[14ch] text-xs font-medium text-muted-foreground tabular-nums"
      render={(part, state) => renderElement("div", { ...part, "data-slot": "questionnaire-progress" }, undefined, state)}
    >
      {text}
    </Progress>
  )
}

function QuestionnaireItem({ className, ...props }: React.ComponentProps<"fieldset">) {
  return (
    <fieldset
      data-slot="questionnaire-item"
      // Takes focus when the question changes, so the keys keep working.
      tabIndex={-1}
      className={cn("flex min-w-0 flex-col gap-4 border-0 p-0 outline-none", className)}
      {...props}
    />
  )
}

function QuestionnaireTitle({ className, ...props }: React.ComponentProps<"legend">) {
  return (
    <legend
      data-slot="questionnaire-title"
      className={cn("mb-4 font-heading text-base leading-snug font-medium text-pretty", className)}
      {...props}
    />
  )
}

/// The answers to one question: radios, or checkboxes where `multiple`. Each
/// choice reports itself through `onPick`.
function QuestionnaireChoices({
  multiple,
  picked,
  onPick,
  labelledBy,
  children,
}: {
  multiple: boolean
  picked: readonly string[]
  onPick: (value: string, checked: boolean) => void
  labelledBy: string
  children: React.ReactNode
}) {
  const slot = { "data-slot": "questionnaire-choices" }
  const className = "group/questionnaire-choices grid min-w-0 gap-2"
  const choices = React.useMemo(() => ({ multiple, picked, onPick }), [multiple, picked, onPick])
  return (
    <Choices value={choices}>
      {multiple ? <div {...slot} className={className}>{children}</div> : (
        <RadioGroup
          aria-labelledby={labelledBy}
          value={picked[0] ?? null}
          onValueChange={(value) => value !== null && onPick(value, true)}
          className={className}
          render={(part, state) => renderElement("div", { ...part, ...slot }, undefined, state)}
        >
          {children}
        </RadioGroup>
      )}
    </Choices>
  )
}

const Choices = React.createContext<{
  multiple: boolean
  picked: readonly string[]
  onPick: (value: string, checked: boolean) => void
}>({ multiple: false, picked: [], onPick: () => {} })

function QuestionnaireChoice({
  value,
  shortcut,
  invalid,
  disabled,
  className,
  children,
}: {
  value: string
  /// The key that picks it, drawn at the end of the row.
  shortcut?: string
  invalid?: boolean
  disabled?: boolean
  className?: string
  children: React.ReactNode
}) {
  const { multiple, picked, onPick } = React.useContext(Choices)
  const props = {
    disabled,
    "aria-keyshortcuts": shortcut,
    "aria-invalid": invalid || undefined,
    className: cn(
      "group/questionnaire-choice relative flex min-h-11 w-full cursor-pointer items-start gap-2.5 rounded-lg border border-input bg-transparent px-3 py-2.5 text-start text-sm transition-colors outline-none select-none hover:bg-muted/50 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/20 data-checked:border-primary/40 data-checked:bg-muted dark:data-checked:bg-muted",
      "data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-disabled:opacity-50",
      className
    ),
    children: (
      <>
        <span
          aria-hidden="true"
          data-slot="questionnaire-choice-indicator"
          className={cn(
            "pointer-events-none relative flex size-4 shrink-0 translate-y-[--spacing(0.45)] items-center justify-center border border-input group-has-data-[slot=questionnaire-choice-description]/questionnaire-choice:translate-y-0.5 group-data-checked/questionnaire-choice:border-primary group-data-checked/questionnaire-choice:bg-primary group-data-checked/questionnaire-choice:text-primary-foreground dark:bg-input/30 dark:group-data-checked/questionnaire-choice:bg-primary",
            multiple ? "rounded-[4px]" : "rounded-full"
          )}
        >
          {multiple ? (
            <CheckIcon className="hidden size-3.5 group-data-checked/questionnaire-choice:block" />
          ) : (
            <span className="hidden size-2 rounded-full bg-primary-foreground group-data-checked/questionnaire-choice:block" />
          )}
        </span>
        <span data-slot="questionnaire-choice-label" className="flex min-w-0 flex-1 flex-col gap-0.5 leading-snug">
          {children}
        </span>
        {shortcut && (
          <span
            aria-hidden="true"
            data-slot="questionnaire-choice-shortcut"
            className="pointer-events-none ms-auto inline-flex size-5 shrink-0 translate-y-[--spacing(0.45)] items-center justify-center rounded-md border border-input bg-background font-mono text-[0.625rem] leading-none font-medium text-muted-foreground group-has-data-[slot=questionnaire-choice-description]/questionnaire-choice:translate-y-0.5"
          >
            {shortcut}
          </span>
        )}
      </>
    ),
  }
  const slot = { "data-slot": "questionnaire-choice" }
  return multiple ? (
    <Checkbox
      {...props}
      checked={picked.includes(value)}
      onCheckedChange={(checked) => onPick(value, checked === true)}
      render={(part, state) => renderElement("button", { ...part, ...slot }, undefined, state)}
    />
  ) : (
    <Radio {...props} value={value} render={(part, state) => renderElement("button", { ...part, ...slot }, undefined, state)} />
  )
}

function QuestionnaireChoiceDescription({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="questionnaire-choice-description" className={cn("text-muted-foreground", className)} {...props} />
}

/// An answer in the reader's own words.
function QuestionnaireInput({ className, ...props }: React.ComponentProps<typeof TextareaBase>) {
  return (
    // Inline in a box of its own, whose baseline is the space under the field.
    <div className="w-full min-w-0">
      <TextareaBase
        data-slot="questionnaire-input"
        rows={1}
        className={cn(
          "field-sizing-content max-h-40 min-h-10 w-full min-w-0 resize-none rounded-lg border border-input bg-transparent px-2.5 py-2 text-base transition-[color,box-shadow,background-color] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
          "selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground",
          className
        )}
        {...props}
      />
    </div>
  )
}

export {
  QuestionnaireChoice,
  QuestionnaireChoiceDescription,
  QuestionnaireChoices,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireProgress,
  QuestionnaireTitle,
}
