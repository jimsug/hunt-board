import type { UserType } from "client/store";
import { Users, useTracker } from "client/store";

// The people an @-mention can complete to: the hunt's, as the feed brings
// them (and anyone else seen on the board), with a name to show.
export default function useMentionableUsers(): UserType[] {
  return useTracker(
    () => Users.find({ displayName: { $ne: undefined } }).fetch(),
    [],
  );
}
