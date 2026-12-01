import type { Claims } from "lib/access";
import { boardAccess, isAssignedOperator, isOperator } from "lib/access";
import { isServiceError, ServiceError } from "lib/compat/error";
import BoardComments from "lib/models/BoardComments";
import Puzzles from "lib/models/Puzzles";
import Tags from "lib/models/Tags";
import WhiteboardEdges from "lib/models/WhiteboardEdges";
import WhiteboardNodes from "lib/models/WhiteboardNodes";
import type { WhiteboardType } from "lib/models/Whiteboards";
import Whiteboards from "lib/models/Whiteboards";
import WhiteboardVersions from "lib/models/WhiteboardVersions";
import type {
  ServerMessage,
  Snapshot,
  WhiteboardLiveState,
} from "lib/protocol";
import { MAX_SOCKETS_PER_USER_PER_BOARD } from "lib/whiteboard/limits";
import type { Change } from "./changes";
import { onChange } from "./changes";
import type { HuntDataChange } from "./huntData";
import {
  currentSettings,
  huntInfoOf,
  onHuntData,
  PUZZLE_VIEWERS,
  peopleOf,
  puzzleViewersOf,
} from "./huntData";
import type { LivePresence, RoomLive } from "./live";
import {
  applyLive,
  clearLiveEditsOfNonEditors,
  createRoomLive,
  joinLive,
  leaveLive,
  presenceOf,
  setLiveClaims,
} from "./live";
import Logger from "./logger";
import { retryParkedPins } from "./pinSync";
import { assertWhiteboardEnabled } from "./whiteboard";
import { takeBigRead } from "./whiteboardVersions";

// A room per board: the sockets on it, their presence, and a subscription
// to the change seam that forwards each change to the board's documents
// down to them. Made on the first join, loading the board; dropped a little
// after the last leave, so a reload doesn't load the board twice.

// What the room needs of a socket. The websocket layer supplies it.
export interface RoomMember {
  id: string;
  claims: Claims;
  // The token the claims came in, renewed with them: comment calls pass it
  // to Jolly Roger, which checks it before acting for this person
  token?: string;
  hideInk: boolean;
  send(message: ServerMessage): void;
  close(code: number, reason: string): void;
}

interface Seat {
  member: RoomMember;
  // Messages that arrived while the member's snapshot was being read, sent
  // after the welcome so the client sees nothing before it
  pending: ServerMessage[] | null;
}

export interface Room {
  id: string;
  live: RoomLive;
  seats: Map<string, Seat>;
  // The ids of the documents the room has sent down, so a removal is only
  // forwarded for a document the room had
  known: Set<string>;
  // When each person was last seen doing something, for the activity feed
  lastSeen: Map<string, { name: string; at: Date }>;
  unsubscribe: () => void;
  dropTimer: ReturnType<typeof setTimeout> | null;
}

// How long an empty room is kept before it's dropped
export let ROOM_GRACE_MS = 5000;
export function setRoomGrace(ms: number) {
  ROOM_GRACE_MS = ms;
}

const rooms = new Map<string, Promise<Room>>();

export const roomCount = () => rooms.size;

// The room for a board if it's loaded (or loading)
export async function roomFor(boardId: string): Promise<Room | undefined> {
  return rooms.get(boardId);
}

async function loadRoom(boardId: string): Promise<Room> {
  const board = await Whiteboards.findOneAsync(boardId);
  if (!board) throw new ServiceError(404, "Unknown whiteboard");
  const room: Room = {
    id: boardId,
    live: createRoomLive(board),
    seats: new Map(),
    known: new Set([boardId]),
    lastSeen: new Map(),
    unsubscribe: () => {},
    dropTimer: null,
  };
  const stopChanges = onChange((change) => {
    try {
      forward(room, change);
    } catch (error) {
      Logger.error("Failed to forward a change to a room", {
        board: boardId,
        collection: change.collection,
        error,
      });
    }
  });
  const stopHuntData = onHuntData((change) => forwardHuntData(room, change));
  // Pins of this board's that Jolly Roger hadn't taken get another round
  retryParkedPins(boardId);
  room.unsubscribe = () => {
    stopChanges();
    stopHuntData();
  };
  return room;
}

function dropRoom(room: Room) {
  if (room.dropTimer) clearTimeout(room.dropTimer);
  room.dropTimer = null;
  room.unsubscribe();
  rooms.delete(room.id);
}

function deliver(seat: Seat, message: ServerMessage) {
  if (seat.pending) seat.pending.push(message);
  else seat.member.send(message);
}

function broadcast(room: Room, message: ServerMessage, except?: string) {
  for (const seat of room.seats.values()) {
    if (seat.member.id !== except) deliver(seat, message);
  }
}

const presenceMessage = (room: Room): ServerMessage => ({
  t: "presence",
  users: presenceOf(room.live),
});

const liveMessage = (presence: LivePresence): ServerMessage => ({
  t: "live",
  ...presence,
});

function noteSeen(room: Room, claims: Claims) {
  room.lastSeen.set(claims.user, { name: claims.name, at: new Date() });
}

// Everything the member's client needs to show the board as it is now.
export async function snapshot(
  board: WhiteboardType,
  claims: Claims,
  { hideInk = false }: { hideInk?: boolean } = {},
): Promise<Snapshot> {
  if (boardAccess(claims, board).access === "none") {
    throw new ServiceError(403, "Not a member of this hunt");
  }
  const boardId = board._id;
  const nodes = (
    await WhiteboardNodes.find({ board: boardId }).fetchAsync()
  ).map((node) => (hideInk ? withoutPoints(node) : node));
  const edges = await WhiteboardEdges.find({ board: boardId }).fetchAsync();
  const versions = await WhiteboardVersions.find(
    { board: boardId },
    { sort: { createdAt: -1 } },
  ).fetchAsync();
  const comments = await BoardComments.find({ board: boardId }).fetchAsync();
  const isHuntBoard = board.puzzle === undefined;
  const hunt = huntInfoOf(board.hunt);
  return {
    board,
    nodes,
    edges,
    versions,
    comments,
    people: peopleOf(board.hunt),
    ...(hunt ? { hunt } : {}),
    settings: currentSettings(),
    ...(isHuntBoard
      ? {
          puzzles: await Puzzles.find({ hunt: board.hunt }).fetchAsync(),
          tags: await Tags.find({ hunt: board.hunt }).fetchAsync(),
          puzzleViewers: puzzleViewersOf(board.hunt),
        }
      : {}),
  };
}

// An ink node as a socket that hides ink gets it: its outline, with no
// points, as Jolly Roger's ink publication sent it. The client keeps such
// nodes hidden but accounts for them when a frame is fitted or tidied.
function withoutPoints<T extends object>(node: T): T {
  if ((node as { type?: unknown }).type !== "ink") return node;
  const { points: _points, ...rest } = node as T & { points?: unknown };
  return rest as T;
}

function remember(room: Room, docs: { _id: string }[]) {
  for (const doc of docs) room.known.add(doc._id);
}

const socketsOf = (room: Room, userId: string) =>
  [...room.seats.values()].filter((seat) => seat.member.claims.user === userId)
    .length;

// Puts the member in the room (loading it if need be), sends them the
// welcome with the snapshot, then whatever changed while it was read, and
// tells the room they're here. The snapshot is one of the member's big
// reads, and they get MAX_SOCKETS_PER_USER_PER_BOARD seats on a board.
export async function joinRoom(
  boardId: string,
  member: RoomMember,
): Promise<Room> {
  await assertWhiteboardEnabled();
  let loading = rooms.get(boardId);
  if (!loading) {
    loading = loadRoom(boardId);
    rooms.set(boardId, loading);
    loading.catch(() => rooms.delete(boardId));
  }
  const room = await loading;
  if (room.dropTimer) {
    clearTimeout(room.dropTimer);
    room.dropTimer = null;
  }
  const board = room.live.board;
  const { access } = boardAccess(member.claims, board);
  if (access === "none")
    throw new ServiceError(403, "Not a member of this hunt");
  if (socketsOf(room, member.claims.user) >= MAX_SOCKETS_PER_USER_PER_BOARD) {
    throw new ServiceError(429, "Too many connections to this board");
  }
  takeBigRead(member.claims.user);

  const seat: Seat = { member, pending: [] };
  room.seats.set(member.id, seat);
  joinLive(room.live, member.id, member.claims);
  noteSeen(room, member.claims);
  try {
    const snap = await snapshot(board, member.claims, {
      hideInk: member.hideInk,
    });
    for (const docs of [
      snap.nodes,
      snap.edges,
      snap.versions,
      snap.comments,
      snap.puzzles ?? [],
      snap.tags ?? [],
    ]) {
      remember(room, docs as { _id: string }[]);
    }
    member.send(welcomeFor(room, member, snap));
  } catch (error) {
    leaveRoom(room, member.id);
    throw error;
  }
  const pending = seat.pending ?? [];
  seat.pending = null;
  for (const message of pending) member.send(message);
  broadcast(room, presenceMessage(room));
  return room;
}

function welcomeFor(
  room: Room,
  member: RoomMember,
  snap?: Snapshot,
): ServerMessage {
  const { claims } = member;
  return {
    t: "welcome",
    user: claims.user,
    name: claims.name,
    mayEdit: claims.mayEdit,
    access: boardAccess(claims, room.live.board).access,
    operator: isOperator(claims),
    assignedOperator: isAssignedOperator(claims),
    board: room.id,
    connection: member.id,
    ...(snap ? { snapshot: snap } : {}),
  };
}

// Takes the member out. The room goes once it's been empty for the grace.
export function leaveRoom(room: Room, memberId: string) {
  if (!room.seats.delete(memberId)) return;
  leaveLive(room.live, memberId);
  broadcast(room, presenceMessage(room));
  if (room.seats.size === 0 && !room.dropTimer) {
    room.dropTimer = setTimeout(() => {
      if (room.seats.size === 0) dropRoom(room);
    }, ROOM_GRACE_MS);
  }
}

// A renewed token on a member's socket. The scope has to be the board's;
// anything else about the claims may change. A hello that also changes
// whether ink is hidden gets the snapshot again, with or without points:
// another of the member's big reads, and when they have none left the
// token is renewed all the same, the ink stays as it was, and the welcome
// comes without the snapshot, followed by a 429 error frame.
export async function renewClaims(
  room: Room,
  memberId: string,
  claims: Claims,
  hideInk?: boolean,
) {
  const seat = room.seats.get(memberId);
  if (!seat) throw new ServiceError(400, "Not on this board");
  if (boardAccess(claims, room.live.board).access === "none") {
    throw new ServiceError(403, "Not a member of this hunt");
  }
  seat.member.claims = claims;
  const cleared = setLiveClaims(room.live, memberId, claims);
  if (cleared) broadcast(room, liveMessage(cleared));
  if (hideInk !== undefined && hideInk !== seat.member.hideInk) {
    try {
      takeBigRead(claims.user);
    } catch (error) {
      if (!isServiceError(error)) throw error;
      seat.member.send(welcomeFor(room, seat.member));
      seat.member.send({
        t: "error",
        id: null,
        code: error.error,
        reason: error.reason,
      });
      return;
    }
    seat.member.hideInk = hideInk;
    const snap = await snapshot(room.live.board, claims, { hideInk });
    seat.member.send(welcomeFor(room, seat.member, snap));
    return;
  }
  seat.member.send(welcomeFor(room, seat.member));
}

// A member's live update, rebroadcast to everyone else once applied.
export async function liveUpdate(
  room: Room,
  memberId: string,
  live: WhiteboardLiveState,
) {
  const seat = room.seats.get(memberId);
  if (!seat) throw new ServiceError(400, "Not on this board");
  const presence = await applyLive(
    room.live,
    memberId,
    seat.member.claims,
    live,
  );
  if (!presence) return;
  noteSeen(room, seat.member.claims);
  broadcast(room, liveMessage(presence), memberId);
}

// Who's been on the board lately, for Jolly Roger's activity feed
export async function activityOf(boardId: string) {
  const room = await rooms.get(boardId);
  if (!room) return [];
  return [...room.lastSeen.entries()]
    .map(([user, { name, at }]) => ({ user, name, lastSeen: at }))
    .toSorted((a, b) => b.lastSeen.getTime() - a.lastSeen.getTime());
}

// Routes one change to the room, if it's about this board, and sends it
// to the sockets that should see it.
function forward(room: Room, change: Change) {
  const { collection, id, doc } = change;
  const board = room.live.board;
  if (collection === Whiteboards.name) {
    if (id !== room.id) return;
    boardChanged(room, doc as WhiteboardType | null);
    return;
  }
  let mine: boolean;
  if (collection === Puzzles.name || collection === Tags.name) {
    if (board.puzzle !== undefined) return;
    mine = doc ? doc.hunt === board.hunt : room.known.has(id);
  } else if (
    collection === WhiteboardNodes.name ||
    collection === WhiteboardEdges.name ||
    collection === WhiteboardVersions.name ||
    collection === BoardComments.name
  ) {
    mine = doc ? doc.board === room.id : room.known.has(id);
  } else {
    return;
  }
  if (!mine) return;

  const message: ServerMessage = { t: "change", collection, id, doc };
  if (doc) room.known.add(id);
  else room.known.delete(id);
  // A socket that hides ink gets the outline of a stroke, not its points
  const outline: ServerMessage | undefined =
    collection === WhiteboardNodes.name && doc?.type === "ink"
      ? { ...message, doc: withoutPoints(doc) }
      : undefined;
  for (const seat of room.seats.values()) {
    deliver(seat, outline && seat.member.hideInk ? outline : message);
  }
}

// Sends what the feed brought about the room's hunt (or every hunt) down to
// its sockets. Who's on each puzzle only matters where there are cards.
function forwardHuntData(room: Room, change: HuntDataChange) {
  const board = room.live.board;
  if (change.hunt !== null && change.hunt !== board.hunt) return;
  if (change.collection === PUZZLE_VIEWERS && board.puzzle !== undefined) {
    return;
  }
  broadcast(room, {
    t: "change",
    collection: change.collection,
    id: change.id,
    doc: change.doc,
  });
}

// The board document changed: a policy or editors change takes live edits
// off whoever may no longer edit, and anyone whose access is gone is
// closed. Removed outright, the board takes its room with it.
function boardChanged(room: Room, board: WhiteboardType | null) {
  if (!board) {
    for (const seat of room.seats.values()) {
      seat.member.close(4404, "Board deleted");
    }
    room.seats.clear();
    dropRoom(room);
    return;
  }
  room.live.board = board;
  broadcast(room, {
    t: "change",
    collection: Whiteboards.name,
    id: room.id,
    doc: board,
  });
  for (const presence of clearLiveEditsOfNonEditors(room.live)) {
    broadcast(room, liveMessage(presence));
  }
  for (const seat of [...room.seats.values()]) {
    if (boardAccess(seat.member.claims, board).access === "none") {
      seat.member.close(4403, "No longer allowed on this board");
      leaveRoom(room, seat.member.id);
    }
  }
}

// Closes every room, for shutdown: members are told the service is going
// and the subscriptions are dropped.
export async function closeRooms(closeMember: (member: RoomMember) => void) {
  for (const loading of [...rooms.values()]) {
    let room: Room;
    try {
      room = await loading;
    } catch {
      continue;
    }
    for (const seat of room.seats.values()) closeMember(seat.member);
    room.seats.clear();
    dropRoom(room);
  }
}
