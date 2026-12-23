import * as React from "react"
import {
  HoverCard as HoverCardRoot,
  HoverCardContent as HoverCardPopup,
  type HoverCardProps,
} from "@ui-sdk/react/hover-card"

import { popupContainer } from "./layer"

/// A hover card with no look of its own: every caller draws its own frame.
function HoverCard(props: HoverCardProps) {
  return <HoverCardRoot container={popupContainer} {...props} />
}

function HoverCardContent(props: React.ComponentProps<typeof HoverCardPopup>) {
  return (
    <HoverCardPopup
      align="center"
      sideOffset={0}
      collisionPadding={0}
      {...props}
    />
  )
}

export { HoverCard, HoverCardContent }
export { HoverCardTrigger } from "@ui-sdk/react/hover-card"
