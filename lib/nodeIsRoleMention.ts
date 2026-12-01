import type {
  BoardCommentContentNodeType,
  BoardCommentRoleMentionNodeType,
} from "./models/BoardComments";

export default function nodeIsRoleMention(
  node: BoardCommentContentNodeType,
): node is BoardCommentRoleMentionNodeType {
  return "type" in node && node.type === "role-mention";
}
