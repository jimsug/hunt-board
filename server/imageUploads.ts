import type { Claims } from "lib/access";
import Whiteboards from "lib/models/Whiteboards";
import { assertUploadableImageType, imageKey, uploadParams } from "./images";
import { assertMayCommentOnBoard } from "./whiteboardShared";

// An upload policy for an image on the board or in a comment, as Jolly
// Roger's createChatImageUpload hands one out: anyone who may comment on the
// board may upload. Undefined when there's no bucket.
export async function createImageUpload(
  claims: Claims,
  boardId: string,
  mimeType: string,
) {
  assertUploadableImageType(mimeType);
  await assertMayCommentOnBoard(claims, boardId);
  const board = await Whiteboards.findOneAsync(boardId, {
    projection: { hunt: 1, puzzle: 1, chatPuzzle: 1 },
  });
  if (!board) return undefined;
  return uploadParams(imageKey(board), mimeType);
}
