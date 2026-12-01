import { faFaceSmile } from "@fortawesome/free-solid-svg-icons/faFaceSmile";
import { faXmark } from "@fortawesome/free-solid-svg-icons/faXmark";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { failedUnreachable, sendCommentWrite } from "client/commentWrites";
import { Meteor } from "client/compat/meteor";
import Avatar from "client/components/Avatar";
import CommentReactions from "client/components/CommentReactions";
import CommentText from "client/components/CommentText";
import EditedMark from "client/components/EditedMark";
import RelativeTime from "client/components/RelativeTime";
import indexedDisplayNames from "client/indexedDisplayNames";
import {
  deleteBoardComment,
  postBoardComment,
  setBoardCommentResolved,
} from "client/methods";
import { Users, useTracker, welcome } from "client/store";
import { Random } from "lib/compat/random";
import type {
  BoardCommentAnchorType,
  BoardCommentType,
} from "lib/models/BoardComments";
import type { CommentThread } from "lib/whiteboard/comments";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Button from "react-bootstrap/Button";
import Modal from "react-bootstrap/Modal";
import { useTranslation } from "react-i18next";
import styled, { css } from "styled-components";
import CommentComposer from "./CommentComposer";

// A dialog that isn't modal, so it sits where it's put rather than where the
// browser puts dialogs. On a phone it's a sheet, as wide and as tall as the
// place it's put allows.
const Panel = styled.dialog<{ $compact: boolean }>`
  position: static;
  margin: 0;
  padding: 0;
  color: inherit;
  display: flex;
  flex-direction: column;
  width: min(320px, calc(100vw - 32px));
  max-height: 70vh;
  border-radius: 8px;
  background: ${({ theme }) => theme.colors.background};
  border: 1px solid ${({ theme }) => theme.colors.border};
  box-shadow: 0 2px 8px rgb(0 0 0 / 15%);
  font-size: 13px;

  ${({ $compact }) =>
    $compact &&
    css`
      flex: 1 1 auto;
      min-height: 0;
      width: 100%;
      max-height: none;
      border-bottom: none;
      border-radius: 12px 12px 0 0;
    `}
`;

const Header = styled.div`
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid ${({ theme }) => theme.colors.border};
`;

const Title = styled.div`
  flex: 1 1 auto;
  min-width: 0;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

const Messages = styled.div`
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px 8px;
`;

const Entry = styled.div`
  display: flex;
  gap: 6px;
  padding: 4px 0;
`;

const EntryBody = styled.div`
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
`;

const Meta = styled.div`
  color: ${({ theme }) => theme.colors.textSecondary};
  font-size: 12px;
`;

const MetaRow = styled.div`
  display: flex;
  align-items: center;
  gap: 4px;
`;

const ReactButton = styled(Button)`
  margin-left: auto;
  padding: 0 4px;
  font-size: 12px;
  line-height: 1.4;
`;

const Footer = styled.div`
  padding: 6px 8px;
  border-top: 1px solid ${({ theme }) => theme.colors.border};
`;

const ResolvedNote = styled.div`
  padding: 4px 8px;
  font-size: 12px;
  color: ${({ theme }) => theme.colors.textSecondary};
`;

// One message in a thread, with its reactions and, for anyone who can
// comment, a button to react, as in chat.
const CommentEntry = ({
  message,
  reactions,
  displayNames,
  selfUserId,
  canComment,
  onError,
}: {
  message: BoardCommentType;
  reactions: BoardCommentType[];
  displayNames: Map<string, string>;
  selfUserId: string;
  canComment: boolean;
  onError: (error: Meteor.Error) => void;
}) => {
  const { t } = useTranslation();
  const [showPicker, setShowPicker] = useState(false);
  const pickerTarget = useRef<HTMLButtonElement>(null);
  const togglePicker = useCallback(() => setShowPicker((shown) => !shown), []);
  const hidePicker = useCallback(() => setShowPicker(false), []);
  const reportReactionError = useCallback(
    (error: unknown) =>
      onError(
        error instanceof Meteor.Error
          ? error
          : new Meteor.Error(
              500,
              error instanceof Error ? error.message : String(error),
            ),
      ),
    [onError],
  );
  const react = t("chat.react", "React");
  const deleted = !!message.deletedAt;
  return (
    <Entry>
      <Avatar
        size={20}
        _id={message.sender}
        displayName={
          message.sender ? displayNames.get(message.sender) : undefined
        }
        rounded
      />
      <EntryBody>
        <MetaRow>
          <Meta>
            {(message.sender && displayNames.get(message.sender)) ??
              t("whiteboard.comments.unknownAuthor", "Someone")}{" "}
            · <RelativeTime date={message.timestamp} minimumUnit="minute" />
            {message.editedAt && !deleted && (
              <>
                {" "}
                <EditedMark editedAt={message.editedAt} />
              </>
            )}
          </Meta>
          {canComment && !deleted && (
            <ReactButton
              ref={pickerTarget}
              size="sm"
              variant="link"
              title={react}
              aria-label={react}
              onClick={togglePicker}
            >
              <FontAwesomeIcon icon={faFaceSmile} />
            </ReactButton>
          )}
        </MetaRow>
        <CommentText
          message={message.content}
          displayNames={displayNames}
          selfUserId={selfUserId}
          deleted={deleted}
        />
        <CommentReactions
          messageId={message._id}
          reactions={reactions}
          displayNames={displayNames}
          selfUserId={selfUserId}
          pickerTarget={pickerTarget}
          showPicker={canComment && showPicker}
          onHidePicker={hidePicker}
          onError={reportReactionError}
          disabled={!canComment}
        />
      </EntryBody>
    </Entry>
  );
};

const NO_REACTIONS: BoardCommentType[] = [];

// A comment thread on the board, or a new comment being written. It's a
// dialog beside the board: when it opens, focus goes to its composer (or
// the panel itself, with nothing to write in, for a thread opened on a
// phone, where the keyboard would cover the board, or for one stepped to
// with N, so the next N still works), and Escape closes it.
const CommentPanel = ({
  thread,
  draft,
  targetLabel,
  canComment,
  compact = false,
  offline,
  focusPanel = false,
  onClose,
  onDeleted,
  onDraftSent,
  onError,
}: {
  thread?: CommentThread<BoardCommentType>;
  draft?: BoardCommentAnchorType;
  targetLabel: string;
  // Off once the hunt is archived; the edit policy never takes it away.
  canComment: boolean;
  // A phone-sized screen: a sheet with finger-sized buttons, and an existing
  // thread doesn't bring up the keyboard.
  compact?: boolean;
  // The connection is down, which takes commenting away until it's back.
  offline: boolean;
  // Focus goes to the panel rather than its composer when it opens.
  focusPanel?: boolean;
  onClose: () => void;
  // Closes the panel once its thread has been deleted.
  onDeleted: () => void;
  onDraftSent: (sentAt: Date) => void;
  // A send, resolve or delete the server refused.
  onError: (error: Meteor.Error) => void;
}) => {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDialogElement>(null);
  // Where focus goes is settled when the panel opens; access changing later
  // (going offline, say) leaves focus wherever the viewer has put it.
  const [focusComposer] = useState(
    () => canComment && !focusPanel && (!!draft || !compact),
  );
  const composerFocusPending = useRef(focusComposer);
  useEffect(() => {
    composerFocusPending.current = false;
    if (!focusComposer) panelRef.current?.focus({ preventScroll: true });
  }, [focusComposer]);
  // The composer stays while the connection is down, with Send off, so
  // whatever is being written survives it.
  const [composerShown, setComposerShown] = useState(canComment);
  if (!offline && composerShown !== canComment) setComposerShown(canComment);
  const composerHasText = useRef(false);
  const setComposerHasText = useCallback((hasText: boolean) => {
    composerHasText.current = hasText;
  }, []);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const selfUserId = useTracker(() => Meteor.userId() ?? "", []);
  const displayNames = useTracker(() => indexedDisplayNames(), []);
  const isOperator = useTracker(() => welcome.get()?.operator ?? false, []);
  const resolvedBy = useTracker(
    () =>
      thread?.root.comment?.resolvedBy
        ? Users.findOne(thread.root.comment.resolvedBy)?.displayName
        : undefined,
    [thread?.root.comment?.resolvedBy],
  );

  const messages = useMemo(
    () => (thread ? [thread.root, ...thread.replies] : []),
    [thread],
  );
  const reactionsByMessage = useMemo(() => {
    const byMessage = new Map<string, BoardCommentType[]>();
    thread?.reactions.forEach((reaction) => {
      if (!reaction.parentId) return;
      const list = byMessage.get(reaction.parentId) ?? [];
      list.push(reaction);
      byMessage.set(reaction.parentId, list);
    });
    return byMessage;
  }, [thread]);
  // Authors can take back a comment until someone else replies; operators
  // can always remove one.
  const canDelete =
    !!thread &&
    canComment &&
    (isOperator ||
      (thread.root.sender === selfUserId &&
        thread.replies.every((r) => r.sender === selfUserId)));

  const reportError = useCallback(
    (error?: Meteor.Error) => {
      if (error) onError(error);
    },
    [onError],
  );

  // A comment that couldn't reach Jolly Roger after its tries keeps its id,
  // so trying the same text again finds it if it did land after all
  const unsent = useRef<{ text: string; id: string } | undefined>(undefined);
  const [offerRetry, setOfferRetry] = useState(false);

  // A refused comment or reply goes back in the composer, and a new comment
  // stays open until the server has it.
  const onSend = useCallback(
    (content: string, onRefused: () => void) => {
      if (!draft && !thread) return;
      const id =
        unsent.current?.text === content ? unsent.current.id : Random.id();
      const sentAt = new Date();
      const args = draft
        ? {
            id,
            content,
            anchor: { node: draft.node, x: draft.x, y: draft.y },
          }
        : { id, content, parentId: thread!.root._id };
      sendCommentWrite(() => postBoardComment.callPromise(args)).then(
        () => {
          unsent.current = undefined;
          if (mounted.current) setOfferRetry(false);
          if (draft && mounted.current) onDraftSent(sentAt);
        },
        (error: Meteor.Error) => {
          const retry = failedUnreachable(error);
          unsent.current = retry ? { text: content, id } : undefined;
          if (mounted.current) setOfferRetry(retry);
          onError(error);
          onRefused();
        },
      );
    },
    [draft, thread, onDraftSent, onError],
  );

  const toggleResolved = useCallback(() => {
    if (!thread) return;
    sendCommentWrite(() =>
      setBoardCommentResolved.callPromise({
        messageId: thread.root._id,
        resolved: !thread.resolved,
      }),
    ).catch(reportError);
  }, [thread, reportError]);

  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const askToDelete = useCallback(() => setConfirmingDelete(true), []);
  const cancelDelete = useCallback(() => setConfirmingDelete(false), []);
  const remove = useCallback(() => {
    if (!thread) return;
    setConfirmingDelete(false);
    sendCommentWrite(() =>
      deleteBoardComment.callPromise({ messageId: thread.root._id }),
    ).catch(reportError);
    onDeleted();
  }, [thread, onDeleted, reportError]);

  // Escape anywhere in the panel closes it, unless something in it (the
  // composer's suggestions, say) has used it, or it comes from the composer
  // with something written there, which it would throw away. The delete
  // dialog is drawn elsewhere on the page, and has its own Escape.
  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDialogElement>) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        !(event.target instanceof Node) ||
        !event.currentTarget.contains(event.target)
      ) {
        return;
      }
      if (
        event.target instanceof HTMLElement &&
        event.target.isContentEditable &&
        composerHasText.current
      ) {
        return;
      }
      event.stopPropagation();
      onClose();
    },
    [onClose],
  );

  const buttonSize = compact ? "lg" : "sm";
  const title = draft
    ? t("whiteboard.comments.newOn", "New comment on {{target}}", {
        target: targetLabel,
        // React escapes the text and title, so i18next's escaping would only
        // show entities. Goes once both i18n inits stop escaping.
        interpolation: { escapeValue: false },
      })
    : t("whiteboard.comments.on", "Comment on {{target}}", {
        target: targetLabel,
        // React escapes the text and title, so i18next's escaping would only
        // show entities. Goes once both i18n inits stop escaping.
        interpolation: { escapeValue: false },
      });

  return (
    <Panel
      ref={panelRef}
      open
      $compact={compact}
      className="nodrag nowheel nopan"
      aria-label={title}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <Header>
        <Title title={title}>{title}</Title>
        {thread && canComment && (
          <Button
            size={buttonSize}
            variant="outline-secondary"
            onClick={toggleResolved}
          >
            {thread.resolved
              ? t("whiteboard.comments.reopen", "Reopen")
              : t("whiteboard.comments.resolve", "Resolve")}
          </Button>
        )}
        {canDelete && (
          <Button
            size={buttonSize}
            variant="outline-danger"
            onClick={askToDelete}
          >
            {t("whiteboard.comments.delete", "Delete")}
          </Button>
        )}
        <Button
          size={buttonSize}
          variant="link"
          onClick={onClose}
          aria-label={t("common.close", "Close")}
        >
          <FontAwesomeIcon icon={faXmark} />
        </Button>
      </Header>
      {thread?.resolved && (
        <ResolvedNote>
          {resolvedBy
            ? t(
                "whiteboard.comments.resolvedBy",
                "Resolved by {{name}}. Replying reopens it.",
                {
                  name: resolvedBy,
                  // React escapes text, so i18next's escaping would only show
                  // entities. Goes once both i18n inits stop escaping.
                  interpolation: { escapeValue: false },
                },
              )
            : t(
                "whiteboard.comments.resolved",
                "Resolved. Replying reopens it.",
              )}
        </ResolvedNote>
      )}
      {messages.length > 0 && (
        <Messages>
          {messages.map((m) => (
            <CommentEntry
              key={m._id}
              message={m}
              reactions={reactionsByMessage.get(m._id) ?? NO_REACTIONS}
              displayNames={displayNames}
              selfUserId={selfUserId}
              canComment={canComment}
              onError={onError}
            />
          ))}
        </Messages>
      )}
      {composerShown && (
        <Footer>
          <CommentComposer
            placeholder={
              draft
                ? t("whiteboard.comments.writePlaceholder", "Write a comment")
                : t("whiteboard.comments.replyPlaceholder", "Reply")
            }
            autoFocus={composerFocusPending.current}
            compact={compact}
            disabled={!canComment}
            retry={offerRetry}
            onSend={onSend}
            onHasTextChange={setComposerHasText}
          />
        </Footer>
      )}
      <Modal show={confirmingDelete} onHide={cancelDelete}>
        <Modal.Header closeButton>
          <Modal.Title>
            {t("whiteboard.comments.deleteTitle", "Delete comment")}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {t(
            "whiteboard.comments.confirmDelete",
            "Delete this comment and every reply to it? This can't be undone.",
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={cancelDelete}>
            {t("common.cancel", "Cancel")}
          </Button>
          <Button variant="danger" onClick={remove}>
            {t("whiteboard.comments.delete", "Delete")}
          </Button>
        </Modal.Footer>
      </Modal>
    </Panel>
  );
};

export default React.memo(CommentPanel);
