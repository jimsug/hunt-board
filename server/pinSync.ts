import type { BoardCommentAnchorType } from "lib/models/BoardComments";
import BoardComments from "lib/models/BoardComments";
import Whiteboards from "lib/models/Whiteboards";
import {
  MAX_PENDING_PINS,
  MAX_PIN_UPDATES_PER_CALL,
  PIN_RETRY_BASE_MS,
  PIN_UPDATE_ATTEMPTS,
} from "lib/whiteboard/limits";
import { commentsViaJollyRoger } from "./commentBackend";
import { callJr } from "./jrCalls";
import Logger from "./logger";

// Pins the board moves itself (a node's comments coming off it as it goes,
// going back as it's restored, following a card they're moved onto), sent
// on to Jolly Roger where the comments live. The copy in BoardComments is
// changed at once, so the board shows the pin where it now is; Jolly Roger
// is told in batches, PIN_UPDATE_ATTEMPTS times at most, after which a pin
// waits ("parked") for the next reconnect or for its board's room to open.
// Until Jolly Roger's own copy comes back the same, the feed keeps this
// one's pin over what Jolly Roger sends. Held in memory: a restart while
// Jolly Roger is away loses what hadn't gone yet.

export const ANCHORS_METHOD = "BoardService.methods.setCommentAnchors";

type Pin = Pick<
  BoardCommentAnchorType,
  "node" | "detachedFrom" | "x" | "y" | "puzzle"
>;

interface Pending {
  board: string;
  pin: Pin;
  attempts: number;
  parked: boolean;
  sending: boolean;
}

const pending = new Map<string /* message */, Pending>();
const timers = new Map<string /* board */, ReturnType<typeof setTimeout>>();

const pinOf = (anchor: BoardCommentAnchorType): Pin => ({
  ...(anchor.node !== undefined ? { node: anchor.node } : {}),
  ...(anchor.detachedFrom !== undefined
    ? { detachedFrom: anchor.detachedFrom }
    : {}),
  x: anchor.x,
  y: anchor.y,
  ...(anchor.puzzle !== undefined ? { puzzle: anchor.puzzle } : {}),
});

export const samePin = (a: Pin, b: Pin) =>
  a.node === b.node &&
  a.detachedFrom === b.detachedFrom &&
  a.x === b.x &&
  a.y === b.y &&
  a.puzzle === b.puzzle;

// The pin this service has given a comment that Jolly Roger hasn't come
// back with yet, if any
export function pendingPin(messageId: string): Pin | undefined {
  return pending.get(messageId)?.pin;
}

// What Jolly Roger sent for a comment: a pin that matches the pending one
// means it has landed
export function heardPin(messageId: string, anchor: BoardCommentAnchorType) {
  const held = pending.get(messageId);
  if (held && !held.sending && samePin(held.pin, pinOf(anchor))) {
    pending.delete(messageId);
  }
}

// Notes that the board moved these comments' pins (already written to the
// copy), to be sent on to Jolly Roger
export async function pinsChanged(boardId: string, messageIds: string[]) {
  if (!commentsViaJollyRoger() || messageIds.length === 0) return;
  const comments = await BoardComments.find(
    { _id: { $in: messageIds }, board: boardId, comment: { $exists: true } },
    { projection: { comment: 1 } },
  ).fetchAsync();
  for (const message of comments) {
    if (!message.comment) continue;
    pending.delete(message._id);
    pending.set(message._id, {
      board: boardId,
      pin: pinOf(message.comment),
      attempts: 0,
      parked: false,
      sending: false,
    });
  }
  // The oldest go first when there are too many to hold
  while (pending.size > MAX_PENDING_PINS) {
    const oldest = pending.keys().next().value!;
    Logger.warn("Dropped a comment pin Jolly Roger hadn't taken", {
      message: oldest,
    });
    pending.delete(oldest);
  }
  schedule(boardId, 0);
}

function schedule(boardId: string, delayMs: number) {
  if (timers.has(boardId)) return;
  const timer = setTimeout(() => {
    timers.delete(boardId);
    flush(boardId).catch((error: unknown) => {
      Logger.error("Failed to send comment pins", { board: boardId, error });
    });
  }, delayMs);
  timer.unref?.();
  timers.set(boardId, timer);
}

async function flush(boardId: string) {
  const batch = [...pending.entries()]
    .filter(
      ([, held]) => held.board === boardId && !held.parked && !held.sending,
    )
    .slice(0, MAX_PIN_UPDATES_PER_CALL);
  if (batch.length === 0) return;
  const board = await Whiteboards.findOneAsync(boardId, {
    projection: { hunt: 1, puzzle: 1 },
  });
  if (!board) {
    for (const [id] of batch) pending.delete(id);
    return;
  }
  for (const [, held] of batch) held.sending = true;
  let failed = false;
  try {
    await callJr(ANCHORS_METHOD, [
      {
        scope: {
          hunt: board.hunt,
          ...(board.puzzle ? { puzzle: board.puzzle } : {}),
        },
        updates: batch.map(([messageId, held]) => ({
          messageId,
          anchor: held.pin,
        })),
      },
    ]);
  } catch (error) {
    failed = true;
    Logger.warn("Jolly Roger didn't take comment pins", {
      board: boardId,
      count: batch.length,
      error,
    });
  }
  let retryIn: number | undefined;
  for (const [id, held] of batch) {
    held.sending = false;
    // A newer pin for the comment replaced this one while it was out
    if (pending.get(id) !== held) continue;
    if (!failed) continue;
    held.attempts += 1;
    if (held.attempts >= PIN_UPDATE_ATTEMPTS) {
      held.parked = true;
    } else {
      retryIn = PIN_RETRY_BASE_MS * 2 ** (held.attempts - 1);
    }
  }
  // More waiting for this board, or a retry due
  if (retryIn !== undefined) schedule(boardId, retryIn);
  else if (
    [...pending.values()].some(
      (held) => held.board === boardId && !held.parked && !held.sending,
    )
  ) {
    schedule(boardId, 0);
  }
}

// Gives parked pins another round: after a reconnect (every board) or when a
// board's room opens (that board's)
export function retryParkedPins(boardId?: string) {
  const boards = new Set<string>();
  for (const held of pending.values()) {
    if (!held.parked || (boardId !== undefined && held.board !== boardId)) {
      continue;
    }
    held.parked = false;
    held.attempts = 0;
    boards.add(held.board);
  }
  for (const board of boards) schedule(board, 0);
}

// Forgets everything (tests), and a board's pins when it goes
export function forgetPins(boardId?: string) {
  for (const [id, held] of [...pending]) {
    if (boardId === undefined || held.board === boardId) pending.delete(id);
  }
  for (const [board, timer] of [...timers]) {
    if (boardId === undefined || board === boardId) {
      clearTimeout(timer);
      timers.delete(board);
    }
  }
}

// What's waiting (tests)
export const pendingPins = () =>
  [...pending.entries()].map(([messageId, held]) => ({ messageId, ...held }));
