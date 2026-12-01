import { ServiceError } from "lib/compat/error";
import type { BoardCommentContentType } from "lib/models/BoardComments";
import { BoardCommentContent } from "lib/models/BoardComments";
import Puzzles from "lib/models/Puzzles";
import nodeIsImage from "lib/nodeIsImage";
import nodeIsMention from "lib/nodeIsMention";
import nodeIsPuzzle from "lib/nodeIsPuzzle";
import nodeIsText from "lib/nodeIsText";
import { Id } from "lib/typedModel/regexes";
import { MAX_COMMENT_LENGTH } from "lib/whiteboard/limits";
import { assertStoredImages } from "./images";

// A comment's content as the composer sends it (a JSON string, in Jolly
// Roger's chat format), checked as Jolly Roger checks a chat message: the
// shape, ids that are ids, puzzle links to the hunt's puzzles, and images
// that were uploaded for the hunt. An edit can keep the images the comment
// already has (before). Jolly Roger checks again when the comment goes
// there.
export async function parseCommentContent(
  raw: string,
  huntId: string,
  before?: BoardCommentContentType,
): Promise<BoardCommentContentType> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ServiceError(400, "A comment's content must be JSON");
  }
  const result = BoardCommentContent.strict().safeParse(parsed);
  if (!result.success) {
    throw new ServiceError(400, "That isn't a comment");
  }
  const content = result.data;

  const length = content.children.reduce(
    (total, child) => total + (nodeIsText(child) ? child.text.length : 0),
    0,
  );
  if (length > MAX_COMMENT_LENGTH) {
    throw new ServiceError(
      400,
      `A comment can't be longer than ${MAX_COMMENT_LENGTH} characters`,
    );
  }
  if (
    content.children.some(
      (child) =>
        (nodeIsMention(child) && !Id.test(child.userId)) ||
        (nodeIsPuzzle(child) && !Id.test(child.puzzleId)),
    )
  ) {
    throw new ServiceError(400, "That isn't a comment");
  }

  const linked = [
    ...new Set(content.children.filter(nodeIsPuzzle).map((c) => c.puzzleId)),
  ];
  if (linked.length > 0) {
    const known = new Set(
      (
        await Puzzles.findAllowingDeleted(
          { _id: { $in: linked }, hunt: huntId },
          { projection: { _id: 1 } },
        ).fetchAsync()
      ).map((p) => p._id),
    );
    const unknown = linked.find((id) => !known.has(id));
    if (unknown !== undefined) {
      throw new ServiceError(400, `Puzzle ${unknown} is not in hunt ${huntId}`);
    }
  }

  const kept = new Set(
    before?.children.filter(nodeIsImage).map((child) => child.url),
  );
  await assertStoredImages(
    huntId,
    content.children
      .filter(nodeIsImage)
      .map((child) => child.url)
      .filter((url) => !kept.has(url)),
  );
  return content;
}
