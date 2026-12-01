import { EJSON } from "lib/compat/ejson";
import type { BoardCommentType } from "lib/models/BoardComments";
import BoardComments from "lib/models/BoardComments";
import type { WhiteboardType } from "lib/models/Whiteboards";
import Whiteboards from "lib/models/Whiteboards";
import { ModelValidationError } from "lib/typedModel/validateWrite";
import { onChange } from "../changes";
import Logger from "../logger";
import { heardPin, pendingPin, retryParkedPins } from "../pinSync";
import type { DataMessage, DdpClient, DdpError, Subscription } from "./ddp";

// A board's comments, from where they live: chat messages in Jolly Roger, in
// the board's chat puzzle (a hunt board's hidden whiteboard puzzle, a
// puzzle's board's own). Each board with a chat gets a subscription to that
// chat; the messages that make up comment threads (a root with its pin, and
// the replies and reactions in its thread) are copied into BoardComments
// under the board, where the rooms send them on. Ordinary chat in the same
// puzzle isn't copied. After a reconnect the server sends the chat again,
// and once it's ready any copy it didn't send is dropped.

export const CHAT_PUBLICATION = "ChatMessages.publications.forPuzzle";
const CHAT = "jr_chatmessages";

type Doc = Record<string, unknown>;

export interface CommentFeeds {
  boards(): string[];
  settled(): Promise<void>;
  stop(): Promise<void>;
}

interface Followed {
  board: string;
  hunt: string;
  chatPuzzle: string;
  sub: Subscription;
  ready: boolean;
  // What the server has sent since the last connect, for the reconcile
  seen: Set<string>;
}

const declared = new Set(
  Object.keys(
    (BoardComments.schema as { shape?: Record<string, unknown> }).shape ?? {},
  ).filter((key) => key !== "_id" && key !== "board" && key !== "hunt"),
);

const chatOf = (board: Pick<WhiteboardType, "puzzle" | "chatPuzzle">) =>
  board.puzzle ?? board.chatPuzzle;

export function startCommentFeeds({
  client,
  logger = Logger,
}: {
  client: DdpClient;
  logger?: Pick<typeof Logger, "info" | "warn" | "error">;
}): CommentFeeds {
  const followed = new Map<string /* board */, Followed>();
  const byChat = new Map<string /* chat puzzle */, Followed>();
  // Each message as the server sent it, merged, so a change can be judged
  const sent = new Map<string, Doc>();
  let stopped = false;
  let queue: Promise<void> = Promise.resolve();

  const enqueue = (work: () => Promise<void>) => {
    queue = queue.then(work).catch((error) => {
      logger.error("Comment feed change failed", { error });
    });
    return queue;
  };

  // The copy of one message: the comment fields, under its board. A pin this
  // service moved that Jolly Roger hasn't taken yet stays as moved.
  async function write(feed: Followed, id: string, doc: Doc) {
    const fields: Doc = { board: feed.board, hunt: feed.hunt };
    for (const [key, value] of Object.entries(doc)) {
      if (declared.has(key)) fields[key] = value;
    }
    const anchor = fields.comment as BoardCommentType["comment"];
    if (anchor) {
      heardPin(id, anchor);
      const ours = pendingPin(id);
      if (ours) {
        fields.comment = {
          ...ours,
          ...(anchor.resolvedAt ? { resolvedAt: anchor.resolvedAt } : {}),
          ...(anchor.resolvedBy ? { resolvedBy: anchor.resolvedBy } : {}),
        };
      }
    }
    const copy = await BoardComments.findOneAllowingDeletedAsync(id);
    if (copy && sameAs(copy as Doc, fields)) return;
    try {
      await BoardComments.upsertAsync({ _id: id }, fields);
    } catch (error) {
      if (!(error instanceof ModelValidationError)) throw error;
      logger.warn("Dropped a comment the copy can't hold", {
        id,
        error: error.message,
      });
    }
  }

  // Whether the copy already holds what would be written
  function sameAs(copy: Doc, fields: Doc) {
    return Object.entries(fields).every(([key, value]) =>
      EJSON.equals(value as never, copy[key] as never),
    );
  }

  async function handle(message: DataMessage) {
    if (stopped || message.collection !== CHAT) return;
    const { id } = message;
    if (message.msg === "removed") {
      sent.delete(id);
      for (const feed of followed.values()) feed.seen.delete(id);
      await BoardComments.removeAsync({ _id: id });
      return;
    }
    const doc: Doc =
      message.msg === "added"
        ? { ...(message.fields ?? {}) }
        : { ...(sent.get(id) ?? {}), ...(message.fields ?? {}) };
    for (const key of message.cleared ?? []) delete doc[key];
    sent.set(id, doc);
    // Only comment threads; the rest of the chat stays in Jolly Roger
    if (!doc.comment && !doc.thread) return;
    const feed = byChat.get(String(doc.puzzle));
    if (!feed) return;
    feed.seen.add(id);
    await write(feed, id, doc);
  }

  async function reconcile(feed: Followed) {
    const copies = await BoardComments.findAllowingDeleted(
      { board: feed.board },
      { projection: { _id: 1 } },
    ).fetchAsync();
    const gone = copies.map((c) => c._id).filter((id) => !feed.seen.has(id));
    if (gone.length > 0) {
      await BoardComments.removeAsync({ _id: { $in: gone } });
    }
    logger.info("Board comments loaded", {
      board: feed.board,
      comments: feed.seen.size,
      dropped: gone.length,
    });
  }

  function follow(board: WhiteboardType) {
    const chatPuzzle = chatOf(board);
    const current = followed.get(board._id);
    if (current?.chatPuzzle === chatPuzzle) return;
    if (current) unfollow(board._id);
    if (!chatPuzzle) return;
    let sub: Subscription;
    const feed: Followed = {
      board: board._id,
      hunt: board.hunt,
      chatPuzzle,
      sub: undefined as never,
      ready: false,
      seen: new Set(),
    };
    sub = client.subscribe(
      CHAT_PUBLICATION,
      [{ puzzleId: chatPuzzle, huntId: board.hunt }],
      {
        onReady: () => {
          if (followed.get(board._id) !== feed || feed.ready) return;
          feed.ready = true;
          void enqueue(() => reconcile(feed));
        },
        onStop: (error?: DdpError) => {
          feed.ready = false;
          if (error) {
            logger.error("Jolly Roger refused a board's chat", {
              board: board._id,
              error: error.message,
            });
          }
        },
      },
    );
    feed.sub = sub;
    followed.set(board._id, feed);
    byChat.set(chatPuzzle, feed);
    logger.info("Following a board's comments", {
      board: board._id,
      chatPuzzle,
    });
  }

  function unfollow(boardId: string) {
    const feed = followed.get(boardId);
    if (!feed) return;
    feed.sub.stop();
    followed.delete(boardId);
    if (byChat.get(feed.chatPuzzle) === feed) byChat.delete(feed.chatPuzzle);
  }

  const stopData = client.onData((message) => {
    void enqueue(() => handle(message));
  });
  const stopDisconnected = client.onDisconnected(() => {
    sent.clear();
    for (const feed of followed.values()) {
      feed.ready = false;
      feed.seen.clear();
    }
  });
  const stopConnected = client.onLogin(() => {
    // Pins that couldn't be sent get another round
    retryParkedPins();
  });
  const stopChanges = onChange(({ collection, id, doc }) => {
    if (collection !== Whiteboards.name) return;
    if (doc) follow(doc as WhiteboardType);
    else unfollow(id);
  });

  const loaded = Whiteboards.find({})
    .fetchAsync()
    .then((boards) => {
      for (const board of boards) follow(board);
    })
    .catch((error: unknown) => {
      logger.error("Couldn't read the boards to follow", { error });
    });

  return {
    boards: () => [...followed.keys()],
    async settled() {
      await loaded;
      await queue;
    },
    async stop() {
      stopped = true;
      stopData();
      stopDisconnected();
      stopConnected();
      stopChanges();
      for (const id of [...followed.keys()]) unfollow(id);
      await queue;
    },
  };
}
