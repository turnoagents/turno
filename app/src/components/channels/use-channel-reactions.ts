import { useMutation } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import i18n from "@/i18n";
import { noteUnreadAsked } from "@/lib/channels/unread-asked";
import {
  markThreadUnreadMutationOptions,
  type ReactionGroup,
  reactToThreadMessageMutationOptions,
} from "@/lib/reactions";
import { useThreadReactions } from "@/lib/thread-reactions";
import { queryClient } from "@/query-client";

export function useChannelReactions({
  channelId,
  threadId,
  lastMessageAt,
}: {
  channelId: string;
  threadId: string;
  lastMessageAt: string | null;
}) {
  /*
   * THE ACTIONS ON A MESSAGE (#474). The reactions are read once for the conversation, keyed by the
   * ids the transcript draws; the quote is a property of the draft being written, so it lives here
   * beside the composer and not inside a message row that re-renders.
   */
  const threadReactions = useThreadReactions(threadId);
  const [replyTo, setReplyTo] = useState<
    { messageId: string; text: string } | undefined
  >(undefined);
  /*
   * THE QUOTE'S OTHER HALF (#487): the keyboard. A reply pressed on a message is a button, not a
   * field, so the caret and the phone's keyboard have to follow it into the composer. The quote
   * drawer is already the app's; this is the one line that puts the person where they type.
   */
  const replyToMessage = useCallback(
    (quoted: { messageId: string; text: string }) => {
      setReplyTo(quoted);
      window.requestAnimationFrame(() => {
        document
          .querySelector<HTMLElement>(
            '[data-slot="composer-input"] [contenteditable="true"]',
          )
          ?.focus();
      });
    },
    [],
  );
  /*
   * THE QUOTE IS THE DRAFT'S, AND IT LEAVES WITH THE MESSAGE (#474 review). The ref this used to
   * keep was read inside `deliver`, which runs after the gates and after a queued drain — by then it
   * held whatever the draft was, and every message after a reply went out quoting the same one. The
   * state is cleared on submit, and the quote travels as an argument from there.
   */
  const reactToMessage = useMutation(
    reactToThreadMessageMutationOptions(threadId),
  );
  /*
   * A REACTION THAT FAILS SAYS SO (#474 review). It used to fail in silence: the chip simply did not
   * move, and nothing told the person whether the press had been taken. The app's own notice, with
   * the same shape every other failure in this screen uses.
   */
  const reactionFailed = useCallback(() => {
    toast.add({
      title: i18n.t("Couldn't save that reaction."),
      type: "error",
    });
  }, []);
  /*
   * A DELIBERATE "UNREAD" OUTLASTS THE SCREEN THAT CAUSED IT (#474). Opening a conversation marks it
   * read, and this screen re-marks it read on every new message while it is open; a person who asks
   * for it to be unread would have that undone by the same effect a beat later. The request stands
   * aside from the screen's own marking until the next message arrives, which is when "unread" is
   * true again on its own terms.
   */
  /** Which message the person last asked to be unread, so its menu can say so (#474 review). */
  const [markedId, setMarkedId] = useState<string | null>(null);
  const markUnread = useMutation(
    markThreadUnreadMutationOptions(queryClient, threadId, () => {
      noteUnreadAsked(channelId, lastMessageAt);
      void queryClient.invalidateQueries({ queryKey: ["channels"] });
    }),
  );
  /*
   * AND A MESSAGE THAT IS NO LONGER HERE IS SAID PLAINLY (#474 review): its run may have been pruned,
   * and a dot that never appears is worse than being told why. Every other failure gets the same
   * notice.
   */
  const unreadFailed = useCallback((error: unknown) => {
    const gone =
      error instanceof Error && /no longer here|404/.test(error.message)
        ? i18n.t("That message is no longer here.")
        : i18n.t("Couldn't mark this conversation unread.");
    toast.add({ title: gone, type: "error" });
  }, []);
  const markUnreadRef = useRef(markUnread);
  markUnreadRef.current = markUnread;
  const handleMarkUnread = useCallback(
    (messageId: string) => {
      setMarkedId(messageId);
      markUnreadRef.current.mutate({ messageId }, { onError: unreadFailed });
    },
    [unreadFailed],
  );
  /*
   * ONE LOCAL MAP, ON TOP OF THE READ. A press answers with the chips as they now stand, and those are
   * written here rather than refetching the conversation: the chip moves the instant it lands, and a
   * slow poll cannot put the old count back.
   */
  const [pressed, setPressed] = useState<
    ReadonlyMap<string, readonly ReactionGroup[]>
  >(new Map());
  const reactions = useMemo(() => {
    const merged = new Map(threadReactions);
    for (const [messageId, chips] of pressed) merged.set(messageId, chips);
    return merged;
  }, [threadReactions, pressed]);
  /*
   * A 👍 OR ✅ ON THE LAST ANSWER IS "CARRY ON" (#481). The rule itself is `shouldAnswer`; what the
   * screen has to add is the conversation it is applied to, read WHEN THE REACTION IS STORED rather
   * than when the picker was clicked. The function is assigned below, once `say`, the question and
   * the run state exist; a reaction lands after a render, so the ref always holds the latest one.
   */
  const answerReaction = useRef<
    (messageId: string, emoji: string, stored: boolean) => Promise<void>
  >(async () => {});
  /**
   * One reaction decision at a time (#481 review). The inbox read is an await before `say`, so the
   * synchronous `turnsRef` counter alone no longer stops the twin press: this ref is set before the
   * wait and cleared after the turn has started (or the decision ended).
   */
  const decidingReaction = useRef(false);
  const pressedRef = useRef(pressed);
  pressedRef.current = pressed;
  const threadReactionsRef = useRef(threadReactions);
  threadReactionsRef.current = threadReactions;
  const reactToMessageRef = useRef(reactToMessage);
  reactToMessageRef.current = reactToMessage;
  const onReact = useCallback(
    (messageId: string, emoji: string) => {
      const chips =
        pressedRef.current.get(messageId) ??
        threadReactionsRef.current.get(messageId) ??
        [];
      const existing = chips.find((chip) => chip.emoji === emoji);
      reactToMessageRef.current.mutate(
        { messageId, emoji, remove: existing?.mine === true },
        {
          onError: reactionFailed,
          onSuccess: (answer) => {
            setPressed((previous) => {
              const next = new Map(previous);
              next.set(answer.messageId, answer.reactions);
              return next;
            });
            /*
             * ASKED AFTER THE STORE ANSWERED, with what it answered. `mine` on the chip is the
             * proof the reaction is on: a press that took it back leaves it false, and the turn is
             * never opened.
             */
            const stored =
              answer.reactions.find((chip) => chip.emoji === emoji)?.mine ===
              true;
            void answerReaction.current(answer.messageId, emoji, stored);
          },
        },
      );
    },
    [reactionFailed],
  );

  return {
    replyTo,
    setReplyTo,
    replyToMessage,
    markedMessageId: markUnread.isSuccess ? markedId : null,
    handleMarkUnread,
    reactions,
    onReact,
    actionsPending: reactToMessage.isPending || markUnread.isPending,
    answerReaction,
    decidingReaction,
  };
}
