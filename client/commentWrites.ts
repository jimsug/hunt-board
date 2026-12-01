import { ServiceError } from "lib/compat/error";
import { JR_UNREACHABLE } from "lib/protocol";
import {
  COMMENT_RETRY_BASE_MS,
  COMMENT_SEND_ATTEMPTS,
} from "lib/whiteboard/limits";
import { Cell } from "./store/tracker";

// Comment writes from this tab: one at a time, and one that couldn't reach
// Jolly Roger (where comments live) is tried COMMENT_SEND_ATTEMPTS times,
// waiting a little longer each time, before it fails for good and the
// person is offered "Try again". Anything Jolly Roger or the board refuses
// fails at once.

export const COULD_NOT_REACH = 503;

// Whether a comment write from this tab is under way, for the composers
export const commentWriteBusy = new Cell(false);

const codeOf = (error: unknown) => (error as { error?: unknown } | null)?.error;

// Jolly Roger couldn't be reached from the server: worth retrying, as the
// board itself is up
const isUnreachable = (error: unknown) =>
  codeOf(error) === COULD_NOT_REACH &&
  (error as { reason?: unknown }).reason === JR_UNREACHABLE;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export async function sendCommentWrite<T>(
  run: () => Promise<T>,
  { wait = sleep }: { wait?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  if (commentWriteBusy.peek()) {
    throw new ServiceError(429, "Your last comment is still being sent");
  }
  commentWriteBusy.set(true);
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        return await run();
      } catch (error) {
        if (!isUnreachable(error) || attempt >= COMMENT_SEND_ATTEMPTS) {
          throw error;
        }
        await wait(COMMENT_RETRY_BASE_MS * 2 ** (attempt - 1));
      }
    }
  } finally {
    commentWriteBusy.set(false);
  }
}

// Whether a write failed for want of a connection, to Jolly Roger after its
// tries or of the board's own socket: worth offering to try again
export const failedUnreachable = (error: unknown) =>
  codeOf(error) === COULD_NOT_REACH;
