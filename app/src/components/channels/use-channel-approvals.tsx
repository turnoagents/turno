import type { Message } from "@ag-ui/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  answerMessage,
  askedSinceLastMessage,
  conversationQuestion,
  useConversationQuestion,
} from "@/components/approvals/question-notice";
import { useNow } from "@/hooks/use-now";
import i18n from "@/i18n";
import {
  answerPersonQuestionMutationOptions,
  approvalInboxOptions,
  carryingOnAfterApproval,
} from "@/lib/approvals";
import { queryClient } from "@/query-client";

/** `9:41` until the server gives up on a native approval. */
function approvalClock(until: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.ceil((until - now) / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function ApprovalWaitNotice({ until }: { until: number | null }) {
  const now = useNow(until !== null, 1_000);
  return (
    <p className="pb-2 text-sm text-muted-foreground" role="status">
      {until === null
        ? i18n.t("Waiting for your approval")
        : i18n.t("Waiting for your approval on this computer. {{time}} left.", {
            time: approvalClock(until, now),
          })}
    </p>
  );
}

export function useChannelApprovals({
  channelId,
  threadId,
  agent,
  agentRef,
  turnsRef,
  sayRef,
  pullHistoryRef,
}: {
  channelId: string;
  threadId: string;
  agent: {
    messages: Message[];
    setMessages: (messages: Message[]) => void;
  };
  agentRef: {
    current: {
      messages: Message[];
      isRunning: boolean;
    };
  };
  turnsRef: { current: number };
  sayRef: {
    current: (
      text: string,
      attachments?: never[],
      sent?: Message,
    ) => Promise<string>;
  };
  pullHistoryRef: {
    current:
      | ((asked?: {
          opening?: boolean;
          expectNewFile?: boolean;
        }) => Promise<void>)
      | null;
  };
}) {
  /**
   * A native approval on this Mac that this conversation is waiting on (#562). The runtime's
   * liveness check does not answer while the desktop sheet is open, so a quiet turn used to be
   * stopped as unreachable and the answer then had nowhere to go. While the server says this Bot
   * has an operation pending, the turn stays alive and the person sees how long is left.
   */
  const [approvalWait, setApprovalWait] = useState<{
    until: number | null;
  } | null>(null);

  /*
   * THE THIRD FACT: THE SERVER HAS THE TURN. When the person answers an approval, the run that asked
   * has already ended here (it stopped on the interrupt), and the server runs the action and carries
   * the conversation on in a turn no browser streams. Neither counter above sees it and neither does
   * `agent.isRunning`, so the conversation sat idle, with no "Thinking" and no Stop, for as long as
   * the Bot went on working: found on the Mac, after Allow once on a Google Maps step.
   *
   * Read from the approval itself, which the server marks `completed` only once that turn has ended,
   * so it is the same record whichever tab or device decided it. Polled faster while it is going, so
   * the conversation stops saying it is working soon after it is done.
   */
  const carryingOn =
    useQuery({
      ...approvalInboxOptions(),
      select: (inbox) => carryingOnAfterApproval(inbox, threadId),
      refetchInterval: (query) =>
        carryingOnAfterApproval(query.state.data, threadId) ? 2_000 : 10_000,
    }).data === true;
  /*
   * When the server's turn ends, what it wrote is read, whether or not the roster says the Bot
   * replied. A turn the person stopped has no reply to announce, and what it said before the Stop
   * would otherwise appear only when the conversation was opened again.
   */
  const wasCarryingOn = useRef(false);
  useEffect(() => {
    if (wasCarryingOn.current && !carryingOn) pullHistoryRef.current?.();
    wasCarryingOn.current = carryingOn;
  }, [carryingOn, pullHistoryRef]);

  /*
   * A question the Bot is waiting on in this conversation. While there is one, what the person sends
   * is their answer to it: it goes through the answer path, which closes the question rather than
   * starting a new turn that leaves it open.
   *
   * A question this conversation's own turn asked is answered by its next turn, run HERE like any
   * other: its steps stream as they happen and Stop stops it. It used to be resumed on the server
   * with nothing here attached to it, so the screen said "reading your answer" with no steps and no
   * Stop until the whole turn was over, and then drew every step at once.
   *
   * A question a routine or a goal asked still goes back to the server, which resumes that run's work
   * with its own tools. Then their words are drawn at once under the id the server stores them under,
   * and the Bot's reply arrives as any turn run away from this tab does, through the history read
   * above. So does an answer given while a turn is still going here, which a turn of its own would
   * race.
   */
  const question = useConversationQuestion(channelId, threadId);
  /*
   * The question a message sent now answers. The inbox above is polled, so a person who answers the
   * moment the Bot asks can be ahead of it: their answer went as a plain message, the question stayed
   * open, and its card and badge came back after the turn it should have closed. So when the
   * transcript shows the Bot asked since the person last spoke, the inbox is read again first.
   */
  const waitingQuestion = useCallback(async () => {
    if (question || !askedSinceLastMessage(agentRef.current.messages))
      return question;
    const inbox = await queryClient
      .fetchQuery({ ...approvalInboxOptions(), staleTime: 0 })
      .catch(() => undefined);
    return conversationQuestion(inbox, channelId, threadId);
  }, [agentRef, channelId, question, threadId]);

  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  const [answeredId, setAnsweredId] = useState<string | null>(null);
  const answerTo = useCallback(
    async (text: string, asked = question) => {
      if (!asked) return;
      const sent = answerMessage(asked, text);
      const idle = turnsRef.current === 0 && !agentRef.current.isRunning;
      const continueHere = await answer.mutateAsync({
        id: asked.id,
        response: text,
        inConversation: idle,
      });
      if (continueHere) {
        await sayRef.current(text, [], sent);
        return;
      }
      setAnsweredId(sent.id);
      agent.setMessages([...agent.messages, sent]);
    },
    [agent, agentRef, answer, question, sayRef, turnsRef],
  );
  // Until a Bot message lands after the answer, the Bot is reading it.
  const answeredAt = answeredId
    ? agent.messages.findIndex((message) => message.id === answeredId)
    : -1;
  const readingAnswer =
    answeredAt !== -1 &&
    !agent.messages
      .slice(answeredAt + 1)
      .some((message) => message.role === "assistant");

  /** Scroll to and focus the approval card that already asks for the person's decision. */
  const reviewApproval = useCallback(() => {
    const cards = document.querySelectorAll<HTMLElement>(
      '[data-slot="decision-card"]',
    );
    const card = cards.item(cards.length - 1);
    if (!card) return;
    card.scrollIntoView({ block: "center", behavior: "smooth" });
    card.querySelector<HTMLElement>('input[type="radio"], button')?.focus?.();
  }, []);

  return {
    approvalWait,
    setApprovalWait,
    carryingOn,
    question,
    waitingQuestion,
    answer,
    answerTo,
    readingAnswer,
    reviewApproval,
  };
}
