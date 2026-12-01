import type {
  BoardCommentContentNodeType,
  BoardCommentImageNodeType,
} from "./models/BoardComments";

export default function nodeIsImage(
  node: BoardCommentContentNodeType,
): node is BoardCommentImageNodeType {
  return "type" in node && node.type === "image";
}
