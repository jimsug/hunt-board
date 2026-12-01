import Whiteboards from "lib/models/Whiteboards";
import type { TagSynonymRule } from "lib/tagNames";
import { onChange } from "../changes";
import {
  forgetHunt,
  setHuntInfo,
  setPeer,
  setPerson,
  setSettings,
  setStatus,
  setSubscriber,
} from "../huntData";
import Logger from "../logger";
import type { DataMessage, DdpClient, DdpError, Subscription } from "./ddp";

// The rest of what the board shows from Jolly Roger, beside puzzles and
// tags: a hunt's people and the hunt itself for every hunt with a board, who
// is on each puzzle for every hunt with a hunt board (its cards show them),
// and the tag synonyms. Kept in memory by huntData.ts, which tells the rooms.
//
// One connection serves every hunt, and Meteor merges a document two
// subscriptions send, so Jolly Roger publishes the people keyed by hunt and
// user (BoardService.publications.peopleForHunt). Presence documents carry
// their hunt (peers, statuses) or their puzzle (subscribers). The image
// bucket's url prefix comes with every logged-in connection.

export const PEOPLE_PUBLICATION = "BoardService.publications.peopleForHunt";
export const SUBSCRIBERS_PUBLICATION = "subscribers.fetchAll";
export const PEERS_PUBLICATION = "mediasoup:metadataAll";
export const STATUSES_PUBLICATION = "UserStatuses.publications.forHunt";
export const TAG_SYNONYMS_PUBLICATION =
  "Settings.publications.tagSynonymsForHuntApp";

const PEOPLE = "board_people";
const HUNTS = "board_hunts";
const SUBSCRIBERS = "subscribers";
const PEERS = "jr_mediasoup_peers";
const STATUSES = "jr_userstatuses";
const SETTINGS = "jr_settings";
const BUCKET = "s3ImageBucketConfigured";
const COLLECTIONS = [PEOPLE, HUNTS, SUBSCRIBERS, PEERS, STATUSES, SETTINGS];

type Doc = Record<string, unknown>;

export interface PeopleFeeds {
  hunts(): string[];
  // Settles once the boards there were at start are followed
  settled(): Promise<void>;
  stop(): void;
}

export interface PeopleFeedOptions {
  client: DdpClient;
  logger?: Pick<typeof Logger, "info" | "warn" | "error">;
}

interface Watched {
  hunt: string;
  // The hunt's boards, and which of them is its hunt board
  boards: Set<string>;
  huntBoard: string | undefined;
  people: Subscription;
  presence: Subscription[];
}

export function startPeopleFeeds({
  client,
  logger = Logger,
}: PeopleFeedOptions): PeopleFeeds {
  const watched = new Map<string, Watched>();
  const boards = new Map<string, string>();
  // The documents as the server sent them, merged, by collection and id
  const mirror = new Map<string, Map<string, Doc>>(
    COLLECTIONS.map((c) => [c, new Map()]),
  );
  // After a reconnect the server sends everything again: what it doesn't
  // send once every subscription is ready is gone
  const subs = new Set<Subscription>();
  const ready = new Set<string>();
  let resent: Map<string, Set<string>> | undefined;

  const asDate = (value: unknown) =>
    value instanceof Date ? value : undefined;

  // Hands the merged document (or its removal) on to the store
  function apply(collection: string, id: string, doc: Doc | undefined) {
    switch (collection) {
      case PEOPLE: {
        const [hunt, user] = id.split(":");
        if (!hunt || !user || !watched.has(hunt)) return;
        setPerson(
          hunt,
          user,
          doc
            ? {
                ...(typeof doc.displayName === "string"
                  ? { displayName: doc.displayName }
                  : {}),
                ...(doc.discordAccount
                  ? { discordAccount: doc.discordAccount as never }
                  : {}),
                ...(typeof doc.customAvatar === "string"
                  ? { customAvatar: doc.customAvatar }
                  : {}),
              }
            : null,
        );
        return;
      }
      case HUNTS:
        if (!watched.has(id)) return;
        setHuntInfo(
          id,
          doc
            ? {
                ...(typeof doc.name === "string" ? { name: doc.name } : {}),
                ...(typeof doc.allowUnlockablePuzzles === "boolean"
                  ? { allowUnlockablePuzzles: doc.allowUnlockablePuzzles }
                  : {}),
              }
            : null,
        );
        return;
      case SUBSCRIBERS:
        setSubscriber(
          id,
          doc && typeof doc.name === "string" && typeof doc.user === "string"
            ? {
                name: doc.name,
                user: doc.user,
                visible: doc.visible === true,
                updatedAt: asDate(doc.updatedAt),
              }
            : null,
        );
        return;
      case PEERS: {
        const hunt = (doc?.hunt ?? huntOfRemoved(PEERS, id)) as string;
        if (!watched.has(hunt)) return;
        setPeer(
          hunt,
          id,
          doc && typeof doc.call === "string" && !doc.deleted
            ? { call: doc.call, createdBy: String(doc.createdBy) }
            : null,
        );
        return;
      }
      case STATUSES: {
        const hunt = (doc?.hunt ?? huntOfRemoved(STATUSES, id)) as string;
        if (!watched.has(hunt)) return;
        const updatedAt = asDate(doc?.updatedAt);
        setStatus(
          hunt,
          id,
          doc &&
            doc.type === "puzzleStatus" &&
            typeof doc.user === "string" &&
            updatedAt
            ? {
                user: doc.user,
                updatedAt,
                ...(typeof doc.puzzle === "string"
                  ? { puzzle: doc.puzzle }
                  : {}),
              }
            : null,
        );
        return;
      }
      case SETTINGS:
        if (doc && doc.name !== "tag.synonyms") return;
        setSettings({
          tagSynonyms:
            doc && !doc.deleted
              ? ((doc.value as { rules?: TagSynonymRule[] } | undefined)
                  ?.rules ?? undefined)
              : undefined,
        });
        return;
      case BUCKET:
        setSettings({
          avatarUrlPrefix:
            doc && typeof doc.urlPrefix === "string"
              ? doc.urlPrefix
              : undefined,
        });
        return;
      default:
    }
  }

  // A removal carries no document, so the hunt is the one it was mirrored
  // under (read before the mirror drops it)
  const removedHunts = new Map<string, unknown>();
  const huntOfRemoved = (collection: string, id: string) =>
    removedHunts.get(`${collection}:${id}`);

  function handle(message: DataMessage) {
    const { collection, id } = message;
    if (collection === BUCKET) {
      apply(
        BUCKET,
        id,
        message.msg === "removed" ? undefined : { ...(message.fields ?? {}) },
      );
      return;
    }
    const docs = mirror.get(collection);
    if (!docs) return;
    if (message.msg === "removed") {
      const old = docs.get(id);
      docs.delete(id);
      removedHunts.set(`${collection}:${id}`, old?.hunt);
      apply(collection, id, undefined);
      removedHunts.delete(`${collection}:${id}`);
      return;
    }
    const doc: Doc =
      message.msg === "added"
        ? { ...(message.fields ?? {}) }
        : { ...(docs.get(id) ?? {}), ...(message.fields ?? {}) };
    for (const key of message.cleared ?? []) delete doc[key];
    docs.set(id, doc);
    resent?.get(collection)?.add(id);
    apply(collection, id, doc);
  }

  function reconcile() {
    if (!resent || [...subs].some((sub) => !ready.has(sub.id))) return;
    for (const [collection, seen] of resent) {
      const docs = mirror.get(collection)!;
      for (const id of [...docs.keys()]) {
        if (!seen.has(id)) handle({ msg: "removed", collection, id });
      }
    }
    resent = undefined;
  }

  function subscribe(name: string, params: unknown[], hunt?: string) {
    let sub: Subscription;
    sub = client.subscribe(name, params, {
      onReady: () => {
        ready.add(sub.id);
        reconcile();
      },
      onStop: (error?: DdpError) => {
        ready.delete(sub.id);
        if (error) {
          logger.error("Jolly Roger refused a subscription", {
            hunt,
            subscription: name,
            error: error.message,
          });
        }
      },
    });
    subs.add(sub);
    return sub;
  }

  function unsubscribe(sub: Subscription) {
    sub.stop();
    subs.delete(sub);
    ready.delete(sub.id);
  }

  function presenceSubs(hunt: string) {
    return [
      subscribe(SUBSCRIBERS_PUBLICATION, [hunt], hunt),
      subscribe(PEERS_PUBLICATION, [hunt], hunt),
      subscribe(STATUSES_PUBLICATION, [{ huntId: hunt }], hunt),
    ];
  }

  // Forgets the documents a hunt's subscriptions brought, as the server
  // would once they stopped
  function dropHuntDocs(hunt: string, presence: boolean) {
    const ofHunt = (
      collection: string,
      test: (id: string, d: Doc) => boolean,
    ) => {
      for (const [id, doc] of [...mirror.get(collection)!]) {
        if (test(id, doc)) mirror.get(collection)!.delete(id);
      }
    };
    ofHunt(PEOPLE, (id) => id.startsWith(`${hunt}:`));
    ofHunt(HUNTS, (id) => id === hunt);
    if (presence) {
      ofHunt(PEERS, (_, d) => d.hunt === hunt);
      ofHunt(STATUSES, (_, d) => d.hunt === hunt);
    }
  }

  function boardAdded(boardId: string, hunt: string, isHuntBoard: boolean) {
    boards.set(boardId, hunt);
    let entry = watched.get(hunt);
    if (!entry) {
      entry = {
        hunt,
        boards: new Set(),
        huntBoard: undefined,
        people: subscribe(PEOPLE_PUBLICATION, [{ huntId: hunt }], hunt),
        presence: [],
      };
      watched.set(hunt, entry);
      logger.info("Following a hunt's people", { hunt });
    }
    entry.boards.add(boardId);
    if (isHuntBoard && !entry.huntBoard) {
      entry.huntBoard = boardId;
      entry.presence = presenceSubs(hunt);
    }
  }

  function boardRemoved(boardId: string) {
    const hunt = boards.get(boardId);
    if (hunt === undefined) return;
    boards.delete(boardId);
    const entry = watched.get(hunt);
    if (!entry) return;
    entry.boards.delete(boardId);
    if (entry.huntBoard === boardId) {
      entry.huntBoard = undefined;
      entry.presence.forEach(unsubscribe);
      entry.presence = [];
      dropHuntDocs(hunt, true);
    }
    if (entry.boards.size === 0) {
      unsubscribe(entry.people);
      watched.delete(hunt);
      dropHuntDocs(hunt, true);
      forgetHunt(hunt);
      logger.info("No longer following a hunt's people", { hunt });
    }
  }

  const tagSynonyms = subscribe(TAG_SYNONYMS_PUBLICATION, []);

  const stopData = client.onData(handle);
  const stopDisconnected = client.onDisconnected(() => {
    ready.clear();
    resent = new Map(COLLECTIONS.map((c) => [c, new Set()]));
  });
  const stopChanges = onChange(({ collection, id, doc }) => {
    if (collection !== Whiteboards.name) return;
    if (doc) boardAdded(id, doc.hunt as string, doc.puzzle === undefined);
    else boardRemoved(id);
  });

  const loaded = Whiteboards.find({}, { projection: { hunt: 1, puzzle: 1 } })
    .fetchAsync()
    .then((existing) => {
      for (const board of existing) {
        boardAdded(board._id, board.hunt, board.puzzle === undefined);
      }
    })
    .catch((error: unknown) => {
      logger.error("Couldn't read the boards to follow", { error });
    });

  return {
    hunts: () => [...watched.keys()],
    settled: () => loaded,
    stop() {
      stopData();
      stopDisconnected();
      stopChanges();
      unsubscribe(tagSynonyms);
      for (const entry of watched.values()) {
        unsubscribe(entry.people);
        entry.presence.forEach(unsubscribe);
        forgetHunt(entry.hunt);
      }
      watched.clear();
    },
  };
}
