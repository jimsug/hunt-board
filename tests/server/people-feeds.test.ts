import { afterAll, beforeAll, beforeEach, describe, it } from "bun:test";
import { assert } from "chai";
import { Random } from "lib/compat/random";
import Puzzles from "lib/models/Puzzles";
import { TAG_SYNONYMS } from "lib/tagNames";
import {
  PEERS_PUBLICATION,
  PEOPLE_PUBLICATION,
  STATUSES_PUBLICATION,
  SUBSCRIBERS_PUBLICATION,
  startPeopleFeeds,
  TAG_SYNONYMS_PUBLICATION,
} from "../../server/feed/people";
import {
  currentSettings,
  huntInfoOf,
  peopleOf,
  puzzleViewersOf,
  resetHuntData,
  viewersSettled,
} from "../../server/huntData";
import currentTagSynonyms from "../../server/tagSynonyms";
import { deleteBoard, ensureBoard } from "../../server/whiteboard";
import type { FakeSocket } from "./fakeDdp";
import { makeClient, quiet, tick } from "./fakeDdp";
import {
  resetDatabase,
  setUpDatabase,
  tearDownDatabase,
  waitForAssertion,
} from "./harness";

// The people feed against a DDP server the test plays on a fake socket:
// a hunt's people and the hunt come keyed by hunt, presence becomes who's
// on each puzzle, the settings come once, and a reconnect drops what the
// server doesn't send again.

type Sub = { id: string; name: string; params: unknown[] };

describe("people feeds", () => {
  beforeAll(setUpDatabase);
  afterAll(tearDownDatabase);
  beforeEach(async () => {
    await resetDatabase();
    resetHuntData();
  });

  const logIn = async (socket: FakeSocket) => {
    socket.open();
    socket.receive({ msg: "connected", session: Random.id() });
    await tick();
    socket.answerLogin();
    await tick();
    return socket.all("sub") as Sub[];
  };
  const ready = (socket: FakeSocket, subs: Sub[]) =>
    socket.receive({ msg: "ready", subs: subs.map((s) => s.id) });
  const started = async () => {
    const made = makeClient();
    const feeds = startPeopleFeeds({ client: made.client, logger: quiet });
    await feeds.settled();
    made.client.connect();
    return { ...made, feeds };
  };
  const puzzleIn = (hunt: string) =>
    Puzzles.insertAsync({
      hunt,
      title: "A puzzle",
      tags: [],
      answers: [],
      expectedAnswerCount: 1,
      createdBy: Random.id(),
    });

  it("follows a hunt board's people and presence, and a puzzle board's people", async () => {
    const huntA = Random.id();
    const huntB = Random.id();
    await ensureBoard({ hunt: huntA });
    await ensureBoard({ hunt: huntB, puzzle: Random.id() });
    const { client, socket, feeds } = await started();
    try {
      const subs = await logIn(socket());
      const named = (name: string) =>
        subs.filter((s) => s.name === name).map((s) => s.params);
      assert.sameDeepMembers(named(PEOPLE_PUBLICATION), [
        [{ huntId: huntA }],
        [{ huntId: huntB }],
      ]);
      assert.deepEqual(named(SUBSCRIBERS_PUBLICATION), [[huntA]]);
      assert.deepEqual(named(PEERS_PUBLICATION), [[huntA]]);
      assert.deepEqual(named(STATUSES_PUBLICATION), [[{ huntId: huntA }]]);
      assert.deepEqual(named(TAG_SYNONYMS_PUBLICATION), [[]]);
      assert.sameMembers(feeds.hunts(), [huntA, huntB]);
    } finally {
      feeds.stop();
      client.close();
    }
  });

  it("keeps each hunt's people and the hunt apart", async () => {
    const huntA = Random.id();
    const huntB = Random.id();
    await ensureBoard({ hunt: huntA });
    await ensureBoard({ hunt: huntB });
    const { client, socket, feeds } = await started();
    const user = Random.id();
    try {
      const subs = await logIn(socket());
      for (const hunt of [huntA, huntB]) {
        socket().receive({
          msg: "added",
          collection: "board_people",
          id: `${hunt}:${user}`,
          fields: { hunt, user, displayName: "Alice" },
        });
      }
      socket().receive({
        msg: "added",
        collection: "board_hunts",
        id: huntA,
        fields: { name: "Hunt A", allowUnlockablePuzzles: true },
      });
      ready(socket(), subs);
      assert.deepEqual(peopleOf(huntA), [{ _id: user, displayName: "Alice" }]);
      assert.deepEqual(huntInfoOf(huntA), {
        _id: huntA,
        name: "Hunt A",
        allowUnlockablePuzzles: true,
      });

      // A rename merges into what was sent; leaving one hunt leaves the other
      socket().receive({
        msg: "changed",
        collection: "board_people",
        id: `${huntA}:${user}`,
        fields: { discordAccount: { id: "1", username: "alice", avatar: "a" } },
      });
      socket().receive({
        msg: "removed",
        collection: "board_people",
        id: `${huntB}:${user}`,
      });
      assert.deepEqual(peopleOf(huntA), [
        {
          _id: user,
          displayName: "Alice",
          discordAccount: { id: "1", username: "alice", avatar: "a" },
        },
      ]);
      assert.deepEqual(peopleOf(huntB), []);
    } finally {
      feeds.stop();
      client.close();
    }
  });

  it("works out who's on each of the hunt's puzzles", async () => {
    const hunt = Random.id();
    await ensureBoard({ hunt });
    const puzzle = await puzzleIn(hunt);
    const elsewhere = await puzzleIn(Random.id());
    const { client, socket, feeds } = await started();
    const [caller, viewer, passive, other] = [1, 2, 3, 4].map(() =>
      Random.id(),
    );
    try {
      const subs = await logIn(socket());
      socket().receive({
        msg: "added",
        collection: "jr_mediasoup_peers",
        id: Random.id(),
        fields: { hunt, call: puzzle, createdBy: caller },
      });
      socket().receive({
        msg: "added",
        collection: "subscribers",
        id: `puzzle:${puzzle}:${viewer}`,
        fields: {
          name: `puzzle:${puzzle}`,
          user: viewer,
          visible: true,
          updatedAt: new Date(),
        },
      });
      socket().receive({
        msg: "added",
        collection: "jr_userstatuses",
        id: Random.id(),
        fields: {
          hunt,
          user: passive,
          type: "puzzleStatus",
          status: "chat",
          puzzle,
          updatedAt: new Date(),
        },
      });
      // Another hunt's puzzle isn't this hunt's business
      socket().receive({
        msg: "added",
        collection: "subscribers",
        id: `puzzle:${elsewhere}:${other}`,
        fields: {
          name: `puzzle:${elsewhere}`,
          user: other,
          visible: true,
          updatedAt: new Date(),
        },
      });
      ready(socket(), subs);
      await waitForAssertion(async () => {
        await viewersSettled();
        assert.deepEqual(puzzleViewersOf(hunt), [
          {
            _id: puzzle,
            hunt,
            rtcViewers: [caller],
            activeViewers: [viewer],
            passiveViewers: [passive],
          },
        ]);
      });

      socket().receive({
        msg: "removed",
        collection: "subscribers",
        id: `puzzle:${puzzle}:${viewer}`,
      });
      await waitForAssertion(async () => {
        await viewersSettled();
        assert.deepEqual(puzzleViewersOf(hunt)[0]?.activeViewers, []);
      });
    } finally {
      feeds.stop();
      client.close();
    }
  });

  it("takes the tag synonyms and the avatar bucket from the settings", async () => {
    const { client, socket, feeds } = await started();
    const rules = [{ kind: "tag" as const, match: "metapuzzle", to: "meta" }];
    try {
      const subs = await logIn(socket());
      assert.equal(currentTagSynonyms(), TAG_SYNONYMS);
      socket().receive({
        msg: "added",
        collection: "jr_settings",
        id: Random.id(),
        fields: { name: "tag.synonyms", value: { rules } },
      });
      socket().receive({
        msg: "added",
        collection: "s3ImageBucketConfigured",
        id: "s3ImageBucketConfigured",
        fields: {
          configured: true,
          urlPrefix: "https://s3.example.test/bucket",
        },
      });
      ready(socket(), subs);
      assert.deepEqual(currentTagSynonyms(), rules);
      assert.equal(
        currentSettings().avatarUrlPrefix,
        "https://s3.example.test/bucket",
      );
    } finally {
      feeds.stop();
      client.close();
    }
  });

  it("drops what the server doesn't send again after a reconnect", async () => {
    const hunt = Random.id();
    await ensureBoard({ hunt });
    const { client, sockets, socket, feeds } = await started();
    const [stays, leaves] = [Random.id(), Random.id()];
    const person = (user: string) => ({
      msg: "added",
      collection: "board_people",
      id: `${hunt}:${user}`,
      fields: { hunt, user, displayName: user },
    });
    try {
      const first = await logIn(socket());
      socket().receive(person(stays));
      socket().receive(person(leaves));
      ready(socket(), first);
      assert.lengthOf(peopleOf(hunt), 2);

      client.dropConnection();
      await waitForAssertion(() => assert.lengthOf(sockets, 2));
      const second = await logIn(socket());
      socket().receive(person(stays));
      // Nothing's dropped until every subscription has resent
      assert.lengthOf(peopleOf(hunt), 2);
      ready(socket(), second);
      assert.deepEqual(
        peopleOf(hunt).map((p) => p._id),
        [stays],
      );
    } finally {
      feeds.stop();
      client.close();
    }
  });

  it("stops following a hunt once its last board goes", async () => {
    const hunt = Random.id();
    const huntBoard = await ensureBoard({ hunt });
    const puzzleBoard = await ensureBoard({ hunt, puzzle: Random.id() });
    const { client, socket, feeds } = await started();
    try {
      const subs = await logIn(socket());
      socket().receive({
        msg: "added",
        collection: "board_people",
        id: `${hunt}:u1`,
        fields: { hunt, user: "u1", displayName: "U" },
      });
      ready(socket(), subs);
      await deleteBoard(huntBoard);
      const unsubbed = () =>
        (socket().all("unsub") as { id: string }[]).map((m) => m.id);
      const idsOf = (name: string) =>
        subs.filter((s) => s.name === name).map((s) => s.id);
      await waitForAssertion(() =>
        assert.includeMembers(unsubbed(), [
          ...idsOf(SUBSCRIBERS_PUBLICATION),
          ...idsOf(PEERS_PUBLICATION),
          ...idsOf(STATUSES_PUBLICATION),
        ]),
      );
      assert.notIncludeMembers(unsubbed(), idsOf(PEOPLE_PUBLICATION));
      assert.lengthOf(peopleOf(hunt), 1);

      await deleteBoard(puzzleBoard);
      await waitForAssertion(() =>
        assert.includeMembers(unsubbed(), idsOf(PEOPLE_PUBLICATION)),
      );
      assert.deepEqual(feeds.hunts(), []);
      assert.deepEqual(peopleOf(hunt), []);
    } finally {
      feeds.stop();
      client.close();
    }
  });
});
