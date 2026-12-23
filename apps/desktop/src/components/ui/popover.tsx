import * as React from "react"
import {
  Popover as PopoverRoot,
  PopoverContent as PopoverPopup,
  type PopoverProps,
} from "@ui-sdk/react/popover"
import { mergeProps, renderElement, type PartProps } from "@ui-sdk/react/primitive"

import { popupContainer } from "./layer"

type AnchorState = [HTMLElement | null, (el: HTMLElement | null) => void]

const AnchorContext = React.createContext<AnchorState>([null, () => {}])

/// A popover with no look of its own: every caller draws its own frame.
function Popover({ children, ...props }: PopoverProps) {
  const anchor = React.useState<HTMLElement | null>(null)
  return (
    <AnchorContext.Provider value={anchor}>
      <PopoverRoot container={popupContainer} {...props}>
        {children}
      </PopoverRoot>
    </AnchorContext.Provider>
  )
}

/// Places the popover against this element rather than its trigger.
function PopoverAnchor({ render, ...props }: PartProps<"div">) {
  const [, setAnchor] = React.useContext(AnchorContext)
  return renderElement("div", mergeProps({ ref: setAnchor }, props), render)
}

function PopoverContent({ anchor, ...props }: React.ComponentProps<typeof PopoverPopup>) {
  const [own] = React.useContext(AnchorContext)
  return (
    <PopoverPopup
      align="center"
      sideOffset={0}
      collisionPadding={0}
      anchor={anchor ?? own ?? undefined}
      {...props}
    />
  )
}

export { Popover, PopoverAnchor, PopoverContent }
export { PopoverClose, PopoverDescription, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover"
