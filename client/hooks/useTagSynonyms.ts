import { ServiceSettings, useTracker } from "client/store";
import { TAG_SYNONYMS, type TagSynonymRule } from "lib/tagNames";

// The server-wide synonym table for a component to pass to the tag helpers:
// Jolly Roger's tag.synonyms setting as the feed brings it, else the
// built-in one. The component renders again when an admin changes it.
export default function useTagSynonyms(): readonly TagSynonymRule[] {
  return useTracker(
    () => ServiceSettings.findOne("service")?.tagSynonyms ?? TAG_SYNONYMS,
    [],
  );
}
