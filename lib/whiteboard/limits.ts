// The server enforces these. The client keeps to the ones it can (batch
// sizes, text and label lengths, ink segments, live drags) so it doesn't send
// what would be refused.
export const MAX_BATCH = 100;
export const MAX_NODES_PER_BOARD = 5000;
// Image nodes count towards MAX_NODES_PER_BOARD too.
export const MAX_IMAGES_PER_BOARD = 100;
export const MAX_EDGES_PER_BOARD = 3000;
export const MAX_TEXT_LENGTH = 2000;
export const MAX_LABEL_LENGTH = 200;
// A comment or reply's text, and a reaction's emoji (one emoji with its
// modifiers: a flag or a skin tone is four UTF-16 code units, a keycap
// three). Jolly Roger's chat capped neither.
export const MAX_COMMENT_LENGTH = 10_000;
// A comment's content as the composer sends it, JSON with its mentions,
// links and images, is allowed this much more room than its text
export const MAX_COMMENT_CONTENT_LENGTH = 4 * MAX_COMMENT_LENGTH;
export const MAX_REACTION_LENGTH = 8;
export const MAX_INK_POINTS = 500;
// All the ink on a board, counted in points once each stroke is simplified
// (about 6 MB).
export const MAX_INK_POINTS_PER_BOARD = 200_000;
export const MAX_COORDINATE = 1_000_000;
export const MAX_DIMENSION = 100_000;
export const MAX_CONTRIBUTORS = 50;
export const MAX_LIVE_DRAG_NODES = 50;
// How many selected nodes a live update can show to others.
export const MAX_LIVE_SELECTION = 50;
// How many live updates a connection can send a second, and in a burst.
// Updates past that are dropped.
export const LIVE_UPDATES_PER_SECOND = 20;
export const LIVE_UPDATE_BURST = 40;
// The same for one person across all their connections, which leaves room
// for a few busy tabs.
export const LIVE_USER_UPDATES_PER_SECOND = 60;
export const LIVE_USER_UPDATE_BURST = 120;
// How deep frames can nest. A longer chain of parents is taken to be a loop
// (which frames moved into each other at the same time can briefly make), so
// nothing that walks up one can hang.
export const MAX_FRAME_DEPTH = 64;
// How many people a board's edit policy can name.
export const MAX_WHITEBOARD_EDITORS = 500;
// How many feeders a meta gets arrows from. Past that, the puzzles created
// first get them.
export const MAX_FEEDERS_PER_META = 200;

// Board history (see versions.ts). A version is a snapshot of the board taken
// just before an edit. A person's edits within VERSION_INTERVAL_MS of their
// first one share a version, as do the edits of anyone who joins in within
// VERSION_JOIN_MS of it starting.
export const VERSION_INTERVAL_MS = 10 * 60 * 1000;
export const VERSION_JOIN_MS = 60 * 1000;
// Every version this new is kept; older ones thin to one an hour.
export const VERSION_KEEP_ALL_MS = 2 * 60 * 60 * 1000;
// A version's compressed payload is stored, and fetched, in pieces this big.
export const VERSION_CHUNK_BYTES = 4 * 1024 * 1024;
// How many big reads one person gets a minute, across all their
// connections: chunks of versions and exports, and the board's snapshot
// (a hello, and a hello that changes whether ink is hidden).
export const BIG_READS_PER_MINUTE = 60;
// How many sockets one person can have on one board.
export const MAX_SOCKETS_PER_USER_PER_BOARD = 16;
// How many part-fetched exports a server keeps at once.
export const MAX_KEPT_EXPORTS = 8;
// The most a board's history can take up, compressed. The oldest versions go
// first, but never the newest.
export const MAX_VERSION_BYTES_PER_BOARD = 256 * 1024 * 1024;
// The same for a puzzle's own board. A hunt can have dozens of them, and a
// busy one's history comes to a few MiB, so this only stops a runaway.
export const MAX_VERSION_BYTES_PER_PUZZLE_BOARD = 32 * 1024 * 1024;
export const versionCapOf = (board: { puzzle?: string | null }) =>
  board.puzzle
    ? MAX_VERSION_BYTES_PER_PUZZLE_BOARD
    : MAX_VERSION_BYTES_PER_BOARD;
// Once a hunt is archived, or a board has gone this long without a new
// version, its history thins to the newest VERSION_KEEP_AFTER_HUNT versions
// plus every reset and restore.
export const VERSION_IDLE_MS = 14 * 24 * 60 * 60 * 1000;
export const VERSION_KEEP_AFTER_HUNT = 10;

// Comments live in Jolly Roger; the service passes each comment call on.
// A call it can't get an answer to in JR_CALL_TIMEOUT_MS fails, as do calls
// past JR_CALLS_IN_FLIGHT at once plus JR_CALL_QUEUE waiting, so a slow
// Jolly Roger sees a bounded number of calls. A tab sends one comment write
// at a time and tries it COMMENT_SEND_ATTEMPTS times (waiting
// COMMENT_RETRY_BASE_MS, doubling) before offering to try again.
export const JR_CALL_TIMEOUT_MS = 10_000;
export const JR_CALLS_IN_FLIGHT = 8;
export const JR_CALL_QUEUE = 32;
export const COMMENT_SEND_ATTEMPTS = 3;
export const COMMENT_RETRY_BASE_MS = 2000;

// Pins the board moves itself (a node deleted or restored) go to Jolly Roger
// in batches of at most MAX_PIN_UPDATES_PER_CALL, PIN_UPDATE_ATTEMPTS times
// each (waiting PIN_RETRY_BASE_MS, doubling), after which they wait for the
// next reconnect or room to open. At most MAX_PENDING_PINS are held.
export const MAX_PIN_UPDATES_PER_CALL = 200;
export const PIN_UPDATE_ATTEMPTS = 3;
export const PIN_RETRY_BASE_MS = 1000;
export const MAX_PENDING_PINS = 2000;
