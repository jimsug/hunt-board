import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
} from "bun:test";
import { assert } from "chai";
import type { Claims } from "lib/access";
import { Random } from "lib/compat/random";
import BoardComments from "lib/models/BoardComments";
import WhiteboardNodes from "lib/models/WhiteboardNodes";
import Whiteboards from "lib/models/Whiteboards";
import {
  COMMENT_SEND_ATTEMPTS,
  JR_CALL_QUEUE,
  JR_CALLS_IN_FLIGHT,
  PIN_UPDATE_ATTEMPTS,
} from "lib/whiteboard/limits";
import { setCommentsViaJollyRoger } from "../../server/commentBackend";
import { COMMENT_METHOD, postComment, react } from "../../server/comments";
import { startCommentFeeds } from "../../server/feed/comments";
import {
  callJr,
  jrCallLoad,
  resetJrCalls,
  setJrClient,
  UNREACHABLE,
} from "../../server/jrCalls";
import {
  ANCHORS_METHOD,
  forgetPins,
  pendingPins,
  pinsChanged,
  retryParkedPins,
} from "../../server/pinSync";
import { ensureBoard, setBoardChatPuzzle } from "../../server/whiteboard";
import type { FakeSocket } from "./fakeDdp";
import { connected, quiet, tick } from "./fakeDdp";
import {
  huntId,
  makeFixtureHunt,
  makeUser,
  rejects,
  resetDatabase,
  setUpDatabase,
  tearDownDatabase,
  waitForAssertion,
} from "./harness";

// Comments living in Jolly Roger: calls passed on over the feed's
// connection (here a socket the test plays Jolly Roger on), within their
// caps; pins the board moves sent after them; and the board's chat copied
// back into BoardComments.

type Method = { id: string; method: string; params: unknown[] };

const methodsOf = (socket: FakeSocket, name: string) =>
  (socket.all("method") as Method[]).filter((m) => m.method === name);
const answer = (socket: FakeSocket, call: Method, result?: unknown) =>
  socket.receive({ msg: "result", id: call.id, result });
const refuse = (
  socket: FakeSocket,
  call: Method,
  code: number,
  reason: string,
) =>
  socket.receive({
    msg: "result",
    id: call.id,
    error: { error: code, reason },
  });

describe("comments in Jolly Roger", () => {
  let member: Claims;
  let boardId: string;
  let socket: () => FakeSocket;

  beforeAll(setUpDatabase);
  afterAll(tearDownDatabase);
  beforeEach(async () => {
    await resetDatabase();
    forgetPins();
    member = makeUser();
    await makeFixtureHunt(member.user);
    boardId = await ensureBoard({ hunt: huntId });
    const made = await connected();
    socket = made.socket;
    setJrClient(made.client);
    setCommentsViaJollyRoger(true);
  });
  afterEach(() => {
    setCommentsViaJollyRoger(false);
    setJrClient(undefined);
    resetJrCalls();
    forgetPins();
  });

  describe("calls", () => {
    it("fails at once without a connection, and maps Jolly Roger's refusals", async () => {
      setJrClient(undefined);
      await rejects(callJr("x", []), new RegExp(UNREACHABLE));
      const made = await connected();
      setJrClient(made.client);
      const refused = callJr("x", []);
      await tick();
      refuse(
        made.socket(),
        methodsOf(made.socket(), "x")[0]!,
        403,
        "Not allowed",
      );
      await rejects(refused, /Not allowed/);
    });

    it("gives up on an unanswered call after the timeout", async () => {
      await rejects(callJr("slow", [], 20), new RegExp(UNREACHABLE));
      assert.deepEqual(jrCallLoad(), { inFlight: 0, waiting: 0 });
    });

    it("holds at most so many calls out and waiting, refusing the rest", async () => {
      const calls = Array.from(
        { length: JR_CALLS_IN_FLIGHT + JR_CALL_QUEUE + 1 },
        () => callJr("busy", []).catch((error: Error) => error),
      );
      await tick();
      assert.deepEqual(jrCallLoad(), {
        inFlight: JR_CALLS_IN_FLIGHT,
        waiting: JR_CALL_QUEUE,
      });
      // The one past the queue has already failed
      const last = await calls.at(-1);
      assert.match(String((last as Error).message), new RegExp(UNREACHABLE));
      assert.lengthOf(methodsOf(socket(), "busy"), JR_CALLS_IN_FLIGHT);
      // Answering one lets a waiting one out, until every one is answered
      const answered = new Set<string>();
      const answerAll = () => {
        for (const call of methodsOf(socket(), "busy")) {
          if (answered.has(call.id)) continue;
          answered.add(call.id);
          answer(socket(), call);
        }
      };
      await waitForAssertion(() => {
        answerAll();
        assert.equal(answered.size, JR_CALLS_IN_FLIGHT + JR_CALL_QUEUE);
      });
      await Promise.all(calls);
      assert.deepEqual(jrCallLoad(), { inFlight: 0, waiting: 0 });
      assert.isAtLeast(COMMENT_SEND_ATTEMPTS, 1);
    });
  });

  describe("passing calls on", () => {
    it("checks a post here, then sends it with the token, the client's id and the card's puzzle", async () => {
      const card = (await WhiteboardNodes.findOneAsync({
        board: boardId,
        type: "puzzle",
      }))!;
      const id = Random.id();
      const posting = postComment(
        member,
        boardId,
        { id, text: "On the card", anchor: { node: card._id, x: 1, y: 2 } },
        "the-token",
      );
      await waitForAssertion(() =>
        assert.lengthOf(methodsOf(socket(), COMMENT_METHOD), 1),
      );
      const call = methodsOf(socket(), COMMENT_METHOD)[0]!;
      assert.deepEqual(call.params, [
        {
          token: "the-token",
          action: {
            op: "post",
            id,
            content: JSON.stringify({
              type: "message",
              children: [{ text: "On the card" }],
            }),
            anchor: { node: card._id, x: 1, y: 2, puzzle: card.puzzle },
          },
        },
      ]);
      answer(socket(), call, id);
      assert.equal(await posting, id);
      // Nothing written here: the feed brings it back
      assert.isUndefined(await BoardComments.findOneAsync(id));
    });

    it("refuses here what the board refuses, sending nothing", async () => {
      await rejects(
        postComment(
          member,
          boardId,
          { text: "Nowhere", anchor: { node: Random.id(), x: 0, y: 0 } },
          "the-token",
        ),
        /can't be pinned there/,
      );
      await rejects(
        react(member, boardId, Random.id(), "not an emoji", true, "the-token"),
        /emoji/,
      );
      assert.lengthOf(methodsOf(socket(), COMMENT_METHOD), 0);
    });
  });

  describe("pins the board moves", () => {
    const pinned = async () => {
      const id = await BoardComments.insertAsync({
        board: boardId,
        hunt: huntId,
        content: { type: "message", children: [{ text: "Pinned" }] },
        sender: member.user,
        timestamp: new Date(),
        createdBy: member.user,
        comment: { x: 5, y: 6, detachedFrom: Random.id() },
      });
      return id;
    };

    it("sends a moved pin, and stops holding it once Jolly Roger has it", async () => {
      const id = await pinned();
      await pinsChanged(boardId, [id]);
      await waitForAssertion(() =>
        assert.lengthOf(methodsOf(socket(), ANCHORS_METHOD), 1),
      );
      const call = methodsOf(socket(), ANCHORS_METHOD)[0]!;
      const [{ updates }] = call.params as [
        { updates: { messageId: string }[] },
      ];
      assert.deepEqual(
        updates.map((u) => u.messageId),
        [id],
      );
      answer(socket(), call);
      await waitForAssertion(() => assert.isFalse(pendingPins()[0]?.sending));
      assert.lengthOf(pendingPins(), 1, "Held until the echo matches");
    });

    it("tries a few times, then waits for the next reconnect or room", async () => {
      const id = await pinned();
      await pinsChanged(boardId, [id]);
      for (let attempt = 1; attempt <= PIN_UPDATE_ATTEMPTS; attempt++) {
        await waitForAssertion(
          () => assert.lengthOf(methodsOf(socket(), ANCHORS_METHOD), attempt),
          10_000,
        );
        refuse(
          socket(),
          methodsOf(socket(), ANCHORS_METHOD).at(-1)!,
          500,
          "No",
        );
      }
      await waitForAssertion(() => assert.isTrue(pendingPins()[0]?.parked));
      await Bun.sleep(100);
      assert.lengthOf(methodsOf(socket(), ANCHORS_METHOD), PIN_UPDATE_ATTEMPTS);
      retryParkedPins(boardId);
      await waitForAssertion(() =>
        assert.lengthOf(
          methodsOf(socket(), ANCHORS_METHOD),
          PIN_UPDATE_ATTEMPTS + 1,
        ),
      );
    }, 20_000);
  });

  describe("the board's chat", () => {
    const chat = Random.id();
    const message = (id: string, fields: object) => ({
      msg: "added",
      collection: "jr_chatmessages",
      id,
      fields: {
        hunt: huntId,
        puzzle: chat,
        content: { type: "message", children: [{ text: "Hi" }] },
        sender: member.user,
        timestamp: new Date(),
        createdBy: member.user,
        createdAt: new Date(),
        deleted: false,
        ...fields,
      },
    });

    it("copies the board's comment threads, not the rest of its chat, and drops what's gone", async () => {
      const stale = await BoardComments.insertAsync({
        board: boardId,
        hunt: huntId,
        content: { type: "message", children: [{ text: "Old" }] },
        sender: member.user,
        timestamp: new Date(),
        createdBy: member.user,
        comment: { x: 0, y: 0 },
      });
      await setBoardChatPuzzle(boardId, chat);
      const feeds = startCommentFeeds({
        client: (await connected()).client,
        logger: quiet,
      });
      // The board was given its chat before the feed started
      await feeds.settled();
      try {
        assert.deepEqual(feeds.boards(), [boardId]);
      } finally {
        await feeds.stop();
      }

      const made = await connected();
      const live = startCommentFeeds({ client: made.client, logger: quiet });
      await live.settled();
      try {
        const sub = (
          made.socket().all("sub") as { id: string; params: unknown[] }[]
        )[0]!;
        assert.deepEqual(sub.params, [{ puzzleId: chat, huntId }]);
        const root = Random.id();
        const reply = Random.id();
        const plain = Random.id();
        made.socket().receive(message(root, { comment: { x: 1, y: 2 } }));
        made.socket().receive(message(reply, { parentId: root, thread: root }));
        made.socket().receive(message(plain, {}));
        made.socket().receive({ msg: "ready", subs: [sub.id] });
        await live.settled();
        assert.equal((await BoardComments.findOneAsync(root))?.board, boardId);
        assert.equal((await BoardComments.findOneAsync(reply))?.thread, root);
        assert.isUndefined(await BoardComments.findOneAsync(plain));
        assert.isUndefined(
          await BoardComments.findOneAllowingDeletedAsync(stale),
          "What Jolly Roger didn't send goes",
        );

        made.socket().receive({
          msg: "removed",
          collection: "jr_chatmessages",
          id: reply,
        });
        await live.settled();
        assert.isUndefined(await BoardComments.findOneAsync(reply));
      } finally {
        await live.stop();
      }
    });

    it("keeps a pin the board moved until Jolly Roger has it", async () => {
      await setBoardChatPuzzle(boardId, chat);
      const made = await connected();
      setJrClient(made.client);
      const live = startCommentFeeds({ client: made.client, logger: quiet });
      await live.settled();
      try {
        const sub = (made.socket().all("sub") as { id: string }[])[0]!;
        const root = Random.id();
        made.socket().receive(message(root, { comment: { x: 1, y: 2 } }));
        made.socket().receive({ msg: "ready", subs: [sub.id] });
        await live.settled();
        // The board moves the pin; Jolly Roger hasn't heard yet and sends
        // the old one again
        await BoardComments.updateAsync(root, { $set: { "comment.x": 50 } });
        await pinsChanged(boardId, [root]);
        made.socket().receive({
          msg: "changed",
          collection: "jr_chatmessages",
          id: root,
          fields: { comment: { x: 1, y: 2 } },
        });
        await live.settled();
        assert.equal((await BoardComments.findOneAsync(root))?.comment?.x, 50);
        // Once it has, its own copy agrees and the hold goes
        await waitForAssertion(() =>
          assert.lengthOf(methodsOf(made.socket(), ANCHORS_METHOD), 1),
        );
        answer(made.socket(), methodsOf(made.socket(), ANCHORS_METHOD)[0]!);
        await waitForAssertion(() => assert.isFalse(pendingPins()[0]?.sending));
        made.socket().receive({
          msg: "changed",
          collection: "jr_chatmessages",
          id: root,
          fields: { comment: { x: 50, y: 2 } },
        });
        await live.settled();
        assert.deepEqual(pendingPins(), []);
      } finally {
        await live.stop();
      }
    });
  });

  it("takes a hunt board's chat puzzle from POST /boards", async () => {
    const chat = Random.id();
    await setBoardChatPuzzle(boardId, chat);
    assert.equal((await Whiteboards.findOneAsync(boardId))?.chatPuzzle, chat);
  });
});
