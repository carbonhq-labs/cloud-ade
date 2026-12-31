import { Deck } from "./Deck";
import { editionMetadata } from "./meta";

export const metadata = editionMetadata("en");

export default function DeckPage() {
  return <Deck edition="en" />;
}
