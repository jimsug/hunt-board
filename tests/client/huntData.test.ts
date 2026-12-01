import { beforeEach, describe, it } from "bun:test";
import { assert } from "chai";
import {
  applyChange,
  applyPresence,
  applySnapshot,
  clearBoard,
  Hunts,
  PuzzleViewers,
  ServiceSettings,
  Users,
} from "client/store";
import type { Presence, Snapshot } from "lib/protocol";

// The hunt's people, the hunt, who's on each puzzle and the settings, as the
// snapshot and the changes bring them into the client's store.

describe("hunt data in the store", () => {
  beforeEach(() => {
    clearBoard();
  });

  const snapshot = (extra: Partial<Snapshot>): Snapshot => ({
    board: { _id: "board1", hunt: "hunt1" },
    nodes: [],
    edges: [],
    versions: [],
    comments: [],
    ...extra,
  });
  const discord = { id: "1", username: "alice", avatar: "a" };

  it("loads the people, the hunt, the viewers and the settings", () => {
    applySnapshot(
      "board1",
      snapshot({
        people: [{ _id: "u1", displayName: "Alice", discordAccount: discord }],
        hunt: { _id: "hunt1", name: "The hunt" },
        settings: { _id: "service", avatarUrlPrefix: "https://s3/b" },
        puzzleViewers: [
          {
            _id: "p1",
            hunt: "hunt1",
            rtcViewers: [],
            activeViewers: ["u1"],
            passiveViewers: [],
          },
        ],
      }),
    );
    assert.deepEqual(Users.findOne("u1")?.discordAccount, discord);
    assert.equal(Hunts.findOne("hunt1")?.name, "The hunt");
    assert.equal(
      ServiceSettings.findOne("service")?.avatarUrlPrefix,
      "https://s3/b",
    );
    assert.deepEqual(PuzzleViewers.findOne("p1")?.activeViewers, ["u1"]);
  });

  it("keeps someone's avatar when presence brings their name", () => {
    applySnapshot(
      "board1",
      snapshot({
        people: [{ _id: "u1", displayName: "Alice", discordAccount: discord }],
      }),
    );
    applyPresence("board1", {
      t: "presence",
      users: [{ connection: "c1", user: "u1", name: "Alice B" }],
    } as Presence);
    assert.deepEqual(Users.findOne("u1"), {
      _id: "u1",
      displayName: "Alice B",
      discordAccount: discord,
    });
  });

  it("keeps the names of people seen on the board the feed didn't send", () => {
    applyPresence("board1", {
      t: "presence",
      users: [{ connection: "c1", user: "u2", name: "Bob" }],
    } as Presence);
    applySnapshot(
      "board1",
      snapshot({ people: [{ _id: "u1", displayName: "Alice" }] }),
    );
    assert.equal(Users.findOne("u2")?.displayName, "Bob");
  });

  it("applies the feed's changes", () => {
    applyChange({
      t: "change",
      collection: "users",
      id: "u3",
      doc: { _id: "u3", displayName: "Carol" },
    });
    applyChange({
      t: "change",
      collection: "puzzle_viewers",
      id: "p1",
      doc: {
        _id: "p1",
        hunt: "hunt1",
        rtcViewers: ["u3"],
        activeViewers: [],
        passiveViewers: [],
      },
    });
    assert.equal(Users.findOne("u3")?.displayName, "Carol");
    assert.deepEqual(PuzzleViewers.findOne("p1")?.rtcViewers, ["u3"]);
    applyChange({
      t: "change",
      collection: "puzzle_viewers",
      id: "p1",
      doc: null,
    });
    assert.isUndefined(PuzzleViewers.findOne("p1"));
  });
});
