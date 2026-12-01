import { TAG_SYNONYMS, type TagSynonymRule } from "lib/tagNames";
import { currentSettings } from "./huntData";

// The synonym table the server applies: Jolly Roger's tag.synonyms setting,
// fed across by the people feed, or the built-in table while there's none.
// Server code passes it to the tag helpers in lib/tagNames.ts.
export default function currentTagSynonyms(): readonly TagSynonymRule[] {
  return currentSettings().tagSynonyms ?? TAG_SYNONYMS;
}
