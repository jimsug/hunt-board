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
import Puzzles from "lib/models/Puzzles";
import { postComment } from "../../server/comments";
import { createImageUpload } from "../../server/imageUploads";
import { ensureBoard, setBoardChatPuzzle } from "../../server/whiteboard";
import {
  archived,
  huntId,
  makeFixtureHunt,
  makeUser,
  rejects,
  resetDatabase,
  setUpDatabase,
  tearDownDatabase,
} from "./harness";

// Comments with what Jolly Roger's chat can hold (mentions, role mentions,
// puzzle links, images), checked as it checks them, and the uploads images
// come from.

const BUCKET = { name: "jr-test-images", region: "us-east-1" };
const bucketUrl = (key: string) =>
  `https://s3.${BUCKET.region}.amazonaws.com/${BUCKET.name}/${key}`;

describe("rich comments", () => {
  let member: Claims;
  let boardId: string;

  beforeAll(setUpDatabase);
  afterAll(tearDownDatabase);
  beforeEach(async () => {
    await resetDatabase();
    member = makeUser();
    await makeFixtureHunt(member.user);
    boardId = await ensureBoard({ hunt: huntId });
    process.env.S3_IMAGE_BUCKET_NAME = BUCKET.name;
    process.env.S3_IMAGE_BUCKET_REGION = BUCKET.region;
    process.env.AWS_ACCESS_KEY_ID = "AKIATESTTESTTESTTEST";
    process.env.AWS_SECRET_ACCESS_KEY = "test-secret-key-for-signing-only";
  });
  afterEach(() => {
    delete process.env.S3_IMAGE_BUCKET_NAME;
    delete process.env.S3_IMAGE_BUCKET_REGION;
  });

  const content = (...children: object[]) =>
    JSON.stringify({ type: "message", children });
  const post = (raw: string) =>
    postComment(member, boardId, {
      content: raw,
      anchor: { x: 10, y: 20 },
    });

  it("takes mentions, role mentions, puzzle links and stored images", async () => {
    const puzzle = (await Puzzles.findOneAsync({ hunt: huntId }))!;
    const image = bucketUrl(`${huntId}/${Random.id()}/${Random.id()}`);
    const children = [
      { text: "Look " },
      { type: "mention" as const, userId: Random.id() },
      { type: "role-mention" as const, roleId: "operator" as const },
      { type: "puzzle" as const, puzzleId: puzzle._id },
      { type: "image" as const, url: image },
    ];
    const id = await post(content(...children));
    assert.deepEqual(
      (await BoardComments.findOneAsync(id))?.content.children,
      children,
    );
  });

  it("refuses links to other hunts' puzzles, images it didn't store, and anything else", async () => {
    await rejects(
      post(content({ type: "puzzle", puzzleId: Random.id() })),
      /is not in hunt/,
    );
    await rejects(
      post(content({ type: "image", url: "https://example.com/x.png" })),
      /isn't one we stored/,
    );
    await rejects(
      post(
        content({
          type: "image",
          url: bucketUrl(`${Random.id()}/${Random.id()}/${Random.id()}`),
        }),
      ),
      /isn't one we stored/,
    );
    await rejects(post("not json"), /must be JSON/);
    await rejects(
      post(content({ type: "script", src: "x" })),
      /isn't a comment/,
    );
    await rejects(post(content({ text: "x".repeat(10_001) })), /longer than/);
    await rejects(
      postComment(member, boardId, { anchor: { x: 0, y: 0 } }),
      /text or its content/,
    );
  });

  describe("uploads", () => {
    it("hands out a policy keyed by the hunt and the board's chat puzzle", async () => {
      const chat = Random.id();
      await setBoardChatPuzzle(boardId, chat);
      const upload = await createImageUpload(member, boardId, "image/png");
      assert.exists(upload);
      const prefix = bucketUrl(`${huntId}/${chat}/`);
      assert.isTrue(upload!.publicUrl.startsWith(prefix));
      assert.match(upload!.publicUrl.slice(prefix.length), /^[A-Za-z0-9]{17}$/);
      assert.equal(upload!.fields["Content-Type"], "image/png");
      assert.include(upload!.uploadUrl, BUCKET.name);
    });

    it("refuses anything but PNG, JPEG and GIF, and anyone who can't comment", async () => {
      await rejects(
        createImageUpload(member, boardId, "image/svg+xml"),
        /PNG, JPEG and GIF/,
      );
      await rejects(
        createImageUpload(archived(member), boardId, "image/png"),
        /archived/,
      );
    });

    it("hands out nothing without a bucket", async () => {
      delete process.env.S3_IMAGE_BUCKET_NAME;
      assert.isUndefined(await createImageUpload(member, boardId, "image/png"));
    });
  });
});
