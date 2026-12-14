import type {
  LearningEvidence,
  LearningProposalDetail,
} from "@openbot/shared/learning";
import {
  type QueryKey,
  type UseQueryOptions,
  useQuery,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { QuotedMessage } from "@/components/channels/quoted-message";
import { SkillFiles } from "@/components/learning/skill-files";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { skillTitle } from "@/lib/learning/display";

/** What one Insight was learned from: the messages a conversation was cited for, or a recording. */
function EvidenceList({ evidence }: { evidence: LearningEvidence[] | null }) {
  const { t } = useTranslation();
  if (evidence === null)
    return (
      <p className="text-muted-foreground text-sm">
        {t("Couldn't load the evidence for this.")}
      </p>
    );
  return (
    <ul className="grid min-w-0 gap-3">
      {evidence.map((entry) => (
        <li
          className="grid min-w-0 gap-2.5 rounded-md bg-muted p-3 text-sm"
          key={`${entry.kind}:${entry.id}`}
        >
          {entry.kind === "conversation" ? (
            <>
              <p className="min-w-0 font-medium">
                {entry.title ?? t("A conversation")}
                {entry.available ? "" : ` ${t("(no longer available)")}`}
              </p>
              {entry.messages.map((message) => (
                <QuotedMessage
                  key={message.id}
                  markdown={message.role === "assistant"}
                  speaker={
                    message.role === "user"
                      ? t("Person")
                      : message.role === "assistant"
                        ? t("Agent")
                        : t("Tool")
                  }
                >
                  {message.content}
                </QuotedMessage>
              ))}
            </>
          ) : (
            <>
              <p className="font-medium">
                {entry.title ?? t("A recording")}
                {entry.available ? "" : ` ${t("(no longer available)")}`}
              </p>
              <p className="text-pretty">
                {entry.events.join(", ") ||
                  (entry.eventCount === 1
                    ? t("{{count}} step", { count: entry.eventCount })
                    : t("{{count}} steps", { count: entry.eventCount }))}
              </p>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * One proposed skill: the SKILL.md it publishes, why, and the evidence. With
 * `onDecide` it carries Approve and Reject while the proposal is pending review;
 * without it the dialog is read-only.
 */
export function ProposalDialog<TKey extends QueryKey>({
  load,
  onDecide,
  deciding,
  decided,
  error,
  publishedNote,
  onClose,
}: {
  load: UseQueryOptions<
    LearningProposalDetail,
    Error,
    LearningProposalDetail,
    TKey
  >;
  onDecide?: (decision: "approve" | "reject") => void;
  deciding: boolean;
  decided?: "approved" | "rejected";
  error?: Error | null;
  /** What the dialog says once the skill is published; the default is written for Admin. */
  publishedNote?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const detail = useQuery(load);
  const proposal = detail.data;
  const status = decided ?? proposal?.status;
  const removal = proposal?.operation === "remove";
  const published =
    publishedNote ??
    t(
      "Published. Agents on this container use it from their next conversation.",
    );
  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {proposal
              ? skillTitle(proposal.title, proposal.description)
              : t("Proposed skill")}
          </DialogTitle>
          {proposal && (
            <DialogDescription>{proposal.description}</DialogDescription>
          )}
        </DialogHeader>
        <DialogBody className="mt-4 gap-5 overflow-y-auto">
          {detail.isPending ? null : detail.error ? (
            <p role="alert" className="text-destructive text-sm">
              {detail.error.message}
            </p>
          ) : (
            <>
              <section className="grid gap-1.5">
                <h3 className="font-medium text-sm">{t("Why")}</h3>
                <p className="text-pretty text-sm">{proposal?.reason}</p>
              </section>
              {proposal && (
                <SkillFiles
                  files={proposal.files.map((file) => ({
                    path: file.path,
                    text: file.content,
                  }))}
                />
              )}
              {proposal && proposal.insights.length > 0 && (
                <section className="grid min-w-0 gap-3">
                  <h3 className="font-medium text-sm">{t("Learned from")}</h3>
                  {proposal.insights.map((insight) => (
                    <div className="grid min-w-0 gap-2" key={insight.id}>
                      <p className="text-pretty text-sm">{insight.statement}</p>
                      <EvidenceList evidence={insight.evidence} />
                    </div>
                  ))}
                </section>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error.message}
            </p>
          )}
        </DialogBody>
        <DialogFooter className="mt-4">
          {onDecide && status === "pending_review" ? (
            <>
              <Button
                disabled={deciding}
                onClick={() => onDecide("reject")}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("Reject")}
              </Button>
              <Button
                disabled={deciding}
                onClick={() => onDecide("approve")}
                size="sm"
                type="button"
              >
                {deciding
                  ? t("Saving…")
                  : removal
                    ? t("Approve removal")
                    : t("Approve and publish")}
              </Button>
            </>
          ) : (
            <>
              {status && status !== "pending_review" && (
                <span
                  className="mr-auto text-muted-foreground text-sm"
                  role="status"
                >
                  {status === "approved"
                    ? removal
                      ? t(
                          "Removed. Agents stop using it from their next conversation.",
                        )
                      : published
                    : removal
                      ? t("Rejected. The skill stays.")
                      : t("Rejected. It won't be published.")}
                </span>
              )}
              <Button onClick={onClose} size="sm" type="button">
                {t("Done")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
