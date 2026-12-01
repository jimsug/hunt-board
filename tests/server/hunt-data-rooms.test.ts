import { afterAll, beforeAll, beforeEach, describe, it } from "bun:test";
import { assert } from "chai";
import type { Claims } from "lib/access";
import { Random } from "lib/compat/random";
import Puzzles from "lib/models/Puzzles";
import type { ServerMessage, Snapshot } from "lib/protocol";
import type { Service } from "../../server/app";
import {
  recomputeViewers,
  resetHuntData,
  setHuntInfo,
  setPerson,
  setSettings,
  setSubscriber,
} from "../../server/huntData";
import { closeRooms } from "../../server/rooms";
import { ensureBoard } from "../../server/whiteboard";
import {
  huntId,
  makeFixtureHunt,
  makeUser,
  resetDatabase,
  setUpDatabase,
  tearDownDatabase,
} from "./harness";
import { startTestService, TestClient, tokenOf } from "./service";

// What the feed brings beside the copies reaches the boards of its hunt: in
// the welcome's snapshot, then as changes.

describe("hunt data in rooms", () => {
  let service: Service;
  let member: Claims;
  const clients: TestClient[] = [];

  beforeAll(async () => {
    await setUpDatabase();
    service = startTestService();
  });
  afterAll(async () => {
    await service.stop();
    await tearDownDatabase();
  });
  beforeEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()));
    await closeRooms(() => {});
    await resetDatabase();
    resetHuntData();
    member = makeUser();
    await makeFixtureHunt(member.user);
  });

  const join = async (claims: Claims) => {
    const client = await TestClient.connect(service.url);
    clients.push(client);
    const welcome = await client.hello(tokenOf(claims));
    return { client, snapshot: welcome.snapshot as Snapshot };
  };
  const changeIn = (collection: string, id: string) => (m: ServerMessage) =>
    m.t === "change" && m.collection === collection && m.id === id;

  it("sends the hunt's people, the hunt and the settings in the snapshot", async () => {
    await ensureBoard({ hunt: huntId });
    const puzzle = (await Puzzles.findOneAsync({ hunt: huntId }))!._id;
    setPerson(huntId, "u1", { displayName: "Alice" });
    setPerson(Random.id(), "u2", { displayName: "Elsewhere" });
    setHuntInfo(huntId, { name: "The hunt", allowUnlockablePuzzles: true });
    setSettings({ avatarUrlPrefix: "https://s3.example.test/b" });
    setSubscriber(`puzzle:${puzzle}:u1`, {
      name: `puzzle:${puzzle}`,
      user: "u1",
      visible: true,
      updatedAt: new Date(),
    });
    await recomputeViewers(huntId);

    const { snapshot } = await join(member);
    assert.deepEqual(snapshot.people, [{ _id: "u1", displayName: "Alice" }]);
    assert.deepEqual(snapshot.hunt, {
      _id: huntId,
      name: "The hunt",
      allowUnlockablePuzzles: true,
    });
    assert.deepInclude(snapshot.settings as object, {
      avatarUrlPrefix: "https://s3.example.test/b",
    });
    assert.deepEqual(snapshot.puzzleViewers, [
      {
        _id: puzzle,
        hunt: huntId,
        rtcViewers: [],
        activeViewers: ["u1"],
        passiveViewers: [],
      },
    ]);
  });

  it("sends changes to the hunt's boards only, and who's on puzzles only where there are cards", async () => {
    await ensureBoard({ hunt: huntId });
    const scopePuzzle = Random.id();
    await ensureBoard({ hunt: huntId, puzzle: scopePuzzle });
    const otherHunt = Random.id();
    await ensureBoard({ hunt: otherHunt });
    const huntBoard = await join(member);
    const puzzleBoard = await join({
      ...member,
      scope: { hunt: huntId, puzzle: scopePuzzle },
    });
    const outsider = await join({ ...makeUser(), scope: { hunt: otherHunt } });

    setPerson(huntId, "u3", { displayName: "Carol" });
    const change = (await huntBoard.client.next(changeIn("users", "u3"))) as {
      doc: unknown;
    };
    assert.deepEqual(change.doc, { _id: "u3", displayName: "Carol" });
    await puzzleBoard.client.next(changeIn("users", "u3"));
    await outsider.client.none(changeIn("users", "u3"));

    const puzzle = (await Puzzles.findOneAsync({ hunt: huntId }))!._id;
    setSubscriber(`puzzle:${puzzle}:u3`, {
      name: `puzzle:${puzzle}`,
      user: "u3",
      visible: true,
      updatedAt: new Date(),
    });
    await recomputeViewers(huntId);
    await huntBoard.client.next(changeIn("puzzle_viewers", puzzle));
    await puzzleBoard.client.none(changeIn("puzzle_viewers", puzzle));

    setSettings({ avatarUrlPrefix: "https://s3.example.test/c" });
    await huntBoard.client.next(changeIn("service_settings", "service"));
    await outsider.client.next(changeIn("service_settings", "service"));
  });
});
