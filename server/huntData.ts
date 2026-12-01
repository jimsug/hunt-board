import { EventEmitter } from "node:events";
import type { DiscordAccountType } from "lib/models/DiscordAccount";
import Puzzles from "lib/models/Puzzles";
import type { PuzzleViewers } from "lib/puzzleViewers";
import computePuzzleViewers, { puzzleViewerInputs } from "lib/puzzleViewers";
import type { TagSynonymRule } from "lib/tagNames";
import Logger from "./logger";

// What the feed brings from Jolly Roger beyond puzzles and tags, held in
// memory: each hunt's people (names and avatars), the hunt itself, who is on
// each puzzle (from its call peers, puzzle subscribers and puzzle statuses),
// and two server-wide settings, the tag synonyms and where custom avatars
// live. None of it is stored; a restart fetches it again. The rooms send it
// down in the snapshot and as changes, to the boards of its hunt.

export interface Person {
  _id: string;
  displayName?: string;
  discordAccount?: DiscordAccountType;
  customAvatar?: string;
}

export interface HuntInfo {
  _id: string;
  name?: string;
  allowUnlockablePuzzles?: boolean;
}

export type PuzzleViewersDoc = { _id: string; hunt: string } & PuzzleViewers;

export interface ServiceSettings {
  _id: "service";
  // Jolly Roger's tag.synonyms setting; absent, the built-in table
  tagSynonyms?: TagSynonymRule[];
  // Where Jolly Roger's custom avatars are read from
  avatarUrlPrefix?: string;
}

// The client collections these go to
export const PEOPLE = "users";
export const HUNTS = "hunts";
export const PUZZLE_VIEWERS = "puzzle_viewers";
export const SETTINGS = "service_settings";

export interface HuntDataChange {
  // The hunt whose boards should hear it, or null for every board
  hunt: string | null;
  collection: string;
  id: string;
  doc: object | null;
}

type Subscriber = {
  name: string;
  user: string;
  visible?: boolean;
  updatedAt?: Date;
};
type Peer = { call: string; createdBy: string };
type Status = { puzzle?: string; user: string; updatedAt: Date };

interface HuntState {
  people: Map<string, Person>;
  info: HuntInfo | undefined;
  peers: Map<string, Peer>;
  statuses: Map<string, Status>;
  viewers: Record<string, PuzzleViewers>;
  viewersTimer: ReturnType<typeof setTimeout> | undefined;
}

const hunts = new Map<string, HuntState>();
// Subscribers carry a puzzle, not a hunt; a hunt's are the ones on its
// puzzles. Keyed as Jolly Roger keys them, by topic and user.
const subscribers = new Map<string, Subscriber>();
let settings: ServiceSettings = { _id: "service" };

const events = new EventEmitter();
events.setMaxListeners(0);

function emit(change: HuntDataChange) {
  events.emit("change", change);
}

// Hears every change until the returned function is called.
export function onHuntData(
  listener: (change: HuntDataChange) => void,
): () => void {
  events.on("change", listener);
  return () => {
    events.off("change", listener);
  };
}

function stateOf(hunt: string): HuntState {
  let state = hunts.get(hunt);
  if (!state) {
    state = {
      people: new Map(),
      info: undefined,
      peers: new Map(),
      statuses: new Map(),
      viewers: {},
      viewersTimer: undefined,
    };
    hunts.set(hunt, state);
  }
  return state;
}

export function setPerson(
  hunt: string,
  user: string,
  person: Omit<Person, "_id"> | null,
) {
  const state = stateOf(hunt);
  if (person) {
    const doc = { _id: user, ...person };
    state.people.set(user, doc);
    emit({ hunt, collection: PEOPLE, id: user, doc });
  } else if (state.people.delete(user)) {
    emit({ hunt, collection: PEOPLE, id: user, doc: null });
  }
}

export function setHuntInfo(hunt: string, info: Omit<HuntInfo, "_id"> | null) {
  const state = stateOf(hunt);
  if (info) {
    const doc = { _id: hunt, ...info };
    state.info = doc;
    emit({ hunt, collection: HUNTS, id: hunt, doc });
  } else if (state.info) {
    state.info = undefined;
    emit({ hunt, collection: HUNTS, id: hunt, doc: null });
  }
}

export function setSettings(change: Partial<Omit<ServiceSettings, "_id">>) {
  // An undefined value clears the setting
  const merged: Record<string, unknown> = { ...settings, ...change };
  for (const [key, value] of Object.entries(change)) {
    if (value === undefined) delete merged[key];
  }
  settings = merged as unknown as ServiceSettings;
  emit({ hunt: null, collection: SETTINGS, id: settings._id, doc: settings });
}

export const currentSettings = (): ServiceSettings => settings;

export const peopleOf = (hunt: string): Person[] => [
  ...(hunts.get(hunt)?.people.values() ?? []),
];
export const huntInfoOf = (hunt: string): HuntInfo | undefined =>
  hunts.get(hunt)?.info;
export const puzzleViewersOf = (hunt: string): PuzzleViewersDoc[] =>
  Object.entries(hunts.get(hunt)?.viewers ?? {}).map(([puzzle, viewers]) => ({
    _id: puzzle,
    hunt,
    ...viewers,
  }));

// Who's on each puzzle is worked out a moment after a burst of presence
// changes, and again every minute so the passive ones age out
const VIEWERS_DELAY_MS = 200;
export const VIEWERS_REFRESH_MS = 60 * 1000;

export function setPeer(hunt: string, id: string, peer: Peer | null) {
  const state = stateOf(hunt);
  if (peer) state.peers.set(id, peer);
  else state.peers.delete(id);
  scheduleViewers(hunt);
}

export function setStatus(hunt: string, id: string, status: Status | null) {
  const state = stateOf(hunt);
  if (status) state.statuses.set(id, status);
  else state.statuses.delete(id);
  scheduleViewers(hunt);
}

export function setSubscriber(id: string, subscriber: Subscriber | null) {
  if (subscriber) subscribers.set(id, subscriber);
  else subscribers.delete(id);
  for (const hunt of hunts.keys()) scheduleViewers(hunt);
}

function scheduleViewers(hunt: string) {
  const state = stateOf(hunt);
  if (state.viewersTimer) return;
  state.viewersTimer = setTimeout(() => {
    state.viewersTimer = undefined;
    recomputeViewers(hunt).catch((error: unknown) => {
      Logger.error("Couldn't work out who's on a hunt's puzzles", {
        hunt,
        error,
      });
    });
  }, VIEWERS_DELAY_MS);
}

export async function recomputeViewers(hunt: string, now = new Date()) {
  const state = hunts.get(hunt);
  if (!state) return;
  const puzzleIds = new Set(
    (await Puzzles.find({ hunt }, { projection: { _id: 1 } }).fetchAsync()).map(
      (puzzle) => puzzle._id,
    ),
  );
  const inputs = puzzleViewerInputs({
    peers: [...state.peers.values()],
    subscribers: [...subscribers.values()],
    statuses: [...state.statuses.values()],
    rtcDisabled: false,
  });
  const previous = state.viewers;
  const computed = computePuzzleViewers({
    callers: inputs.callers.filter((c) => puzzleIds.has(c.puzzle)),
    subscriptions: inputs.subscriptions.filter((s) => puzzleIds.has(s.puzzle)),
    interactions: inputs.interactions.filter((i) => puzzleIds.has(i.puzzle)),
    now,
    previous,
  });
  if (computed === previous || hunts.get(hunt) !== state) return;
  state.viewers = computed;
  for (const [puzzle, viewers] of Object.entries(computed)) {
    if (Object.hasOwn(previous, puzzle) && previous[puzzle] === viewers) {
      continue;
    }
    emit({
      hunt,
      collection: PUZZLE_VIEWERS,
      id: puzzle,
      doc: { _id: puzzle, hunt, ...viewers },
    });
  }
  for (const puzzle of Object.keys(previous)) {
    if (!Object.hasOwn(computed, puzzle)) {
      emit({ hunt, collection: PUZZLE_VIEWERS, id: puzzle, doc: null });
    }
  }
}

// Settles once every scheduled recompute has run (tests)
export async function viewersSettled() {
  while ([...hunts.values()].some((state) => state.viewersTimer)) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

let refreshTimer: ReturnType<typeof setInterval> | undefined;

export function startViewerRefresh() {
  if (refreshTimer) return;
  refreshTimer = setInterval(() => {
    for (const hunt of hunts.keys()) scheduleViewers(hunt);
  }, VIEWERS_REFRESH_MS);
  refreshTimer.unref();
}

export function stopViewerRefresh() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = undefined;
}

// Drops what's held for a hunt no longer followed. Its boards are gone, so
// nobody needs telling.
export function forgetHunt(hunt: string) {
  const state = hunts.get(hunt);
  if (state?.viewersTimer) clearTimeout(state.viewersTimer);
  hunts.delete(hunt);
}

// Empties everything (tests)
export function resetHuntData() {
  for (const hunt of [...hunts.keys()]) forgetHunt(hunt);
  subscribers.clear();
  settings = { _id: "service" };
}
