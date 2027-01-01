import { translate } from "@/lib/i18n";
export const MESSAGE_REACTIONS = {
  thumbsup: { glyph: "👍", get label() { return translate("Thumbs up"); } },
  heart: { glyph: "❤️", get label() { return translate("Heart"); } },
  tada: { glyph: "🎉", get label() { return translate("Party popper"); } },
  eyes: { glyph: "👀", get label() { return translate("Eyes"); } },
  white_check_mark: { glyph: "✅", get label() { return translate("Check mark"); } },
  rocket: { glyph: "🚀", get label() { return translate("Rocket"); } },
};

export type MessageReaction = keyof typeof MESSAGE_REACTIONS;

export function isMessageReaction(value: string): value is MessageReaction {
  return Object.hasOwn(MESSAGE_REACTIONS, value);
}

export const MESSAGE_REACTION_CHOICES = Object.keys(MESSAGE_REACTIONS).filter(isMessageReaction);
