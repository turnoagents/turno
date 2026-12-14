import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { deleteChannelMutationOptions } from "@/lib/channels/mutations";
import { type DeleteQuestion, deleteQuestion } from "@/lib/delete-question";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/**
 * The question, naming the conversation by what the sidebar calls it (`conversationTitle`). A
 * conversation nobody has used yet has no name to quote.
 *
 * Ported from CopilotKit/OpenBot, #1535 and #1563 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
 */
export function deleteConversationQuestion(title: string): DeleteQuestion {
  return deleteQuestion(title, "Delete this conversation?");
}

/**
 * What deleting takes away, in the words of the edition it happens in.
 *
 * SOLO HAS NOBODY ELSE IN THE CONVERSATION. "It disappears for everyone in the conversation" told one
 * person, alone on their own machine, that somebody else would notice.
 *
 * Ported from CopilotKit/OpenBot, #1563 (MIT).
 */
export function deleteConversationOutcome(
  edition: "team" | "personal" | undefined,
): string {
  return edition === "team"
    ? "It disappears for everyone in the conversation."
    : "It's deleted, with all its messages.";
}

/**
 * Confirms deleting a conversation, naming it, and deletes it.
 *
 * `title` is the conversation's own name, never its channel `name`: that is the Bot's for every
 * one-Bot conversation, and "Delete Personal Assistant?" asked about the wrong thing.
 *
 * Shared by the sidebar row's menu and the Bot panel beside an open conversation, so both ask the
 * same question and fail the same way. `leave` runs before the delete when the conversation is the
 * one on screen: the roster invalidates the moment the delete lands, and whatever drew this dialog
 * can unmount while the rest of the work is still owed, leaving somebody looking at a conversation
 * that no longer exists. Leaving first is safe in the other direction: a refused delete puts them on
 * the roster with the conversation still in it, and the dialog says why.
 */
export function DeleteConversationDialog({
  channelId,
  leave,
  onOpenChange,
  open,
  title,
}: {
  channelId: string;
  /** Navigates away from the conversation. Only passed where it is the one on screen. */
  leave?: () => Promise<unknown>;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  /** What the conversation is called (`conversationTitle`), or empty when it has no name yet. */
  title: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  /*
   * Undefined until the capabilities answer: an edition not known yet must not claim the delete
   * happens for a team, which would be wrong on Solo and the one wording that cannot be taken back.
   */
  const edition = useQuery(deploymentCapabilitiesQueryOptions()).data?.edition;
  const deleteChannel = useMutation(deleteChannelMutationOptions(queryClient));
  const { reset } = deleteChannel;

  // A refusal from a previous attempt is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const confirm = async () => {
    if (leave) await leave();
    try {
      await deleteChannel.mutateAsync(channelId);
    } catch {
      // The error is on the mutation and rendered below; leaving it open says "not done".
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {(() => {
              const question = deleteConversationQuestion(title);
              return t(question.key, question.values);
            })()}
          </DialogTitle>
          <DialogDescription>
            {t(deleteConversationOutcome(edition))}
          </DialogDescription>
        </DialogHeader>
        {deleteChannel.error ? (
          <p className="text-destructive text-sm">
            {deleteChannel.error.message}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            {t("Cancel")}
          </Button>
          <Button
            disabled={deleteChannel.isPending}
            onClick={() => {
              void confirm();
            }}
            size="sm"
            variant="destructive"
          >
            {deleteChannel.isPending ? t("Deleting…") : t("Delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
