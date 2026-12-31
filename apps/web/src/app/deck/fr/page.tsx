import { Deck } from "../Deck";
import { editionMetadata } from "../meta";

export const metadata = editionMetadata("fr");

export default function FrenchDeckPage() {
  return <Deck edition="fr" />;
}
