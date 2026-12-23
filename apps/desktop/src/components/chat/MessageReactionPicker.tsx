import { SmilePlus } from "lucide-react";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
import type { Ref } from "react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MESSAGE_REACTIONS, MESSAGE_REACTION_CHOICES, type MessageReaction } from "@/lib/messageReactions";

export default function MessageReactionPicker({ selected, onSelect, align = "end", busy, triggerRef }: {
  selected: readonly MessageReaction[];
  onSelect: (emoji: MessageReaction) => void;
  align?: "start" | "end";
  busy?: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger render={<PopoverTrigger render={<Button ref={triggerRef} type="button" variant="ghost" size="icon-xs" aria-label="Add reaction"
              aria-disabled={busy || undefined} className="message-reaction-trigger text-muted-foreground"
              onClick={(event) => { if (busy) event.preventDefault(); }} />} />}>
              <SmilePlus />
            </TooltipTrigger>
        <TooltipContent>Add reaction</TooltipContent>
      </Tooltip>
      <PopoverContent aria-label="Choose a reaction" side="top" align={align} sideOffset={5} collisionPadding={8}
          className="z-50 max-w-(--available-width) origin-(--transform-origin) overflow-x-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl">
          <Toolbar aria-label="Emoji reactions" orientation="horizontal" loop className="flex w-max items-center gap-0.5">
            {MESSAGE_REACTION_CHOICES.map((emoji) => {
              const { glyph, label } = MESSAGE_REACTIONS[emoji];
              return (
                <PopoverClose key={emoji} render={<ToolbarButton render={<Button type="button" variant="ghost" size="icon" aria-label={label} aria-pressed={selected.includes(emoji)}
                      className="text-base transition-colors aria-pressed:bg-muted aria-pressed:border-ring/30"
                      onClick={() => onSelect(emoji)} />} />}>
                      <span aria-hidden="true">{glyph}</span>
                    </PopoverClose>
              );
            })}
          </Toolbar>
        </PopoverContent>
    </Popover>
  );
}
