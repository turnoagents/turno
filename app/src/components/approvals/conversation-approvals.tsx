import { IconCheck } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Separator } from "@/components/ui/separator";
import {
  type ApprovalMode,
  approvalInboxOptions,
  approvalMode,
  approvalPreferencesMutationOptions,
  modeWithinCap,
} from "@/lib/approvals";
import { queryClient } from "@/query-client";
import { ConversationAllowances } from "./conversation-allowances";

/** The choices, in the words of the 01/12 Figma. */
const MODE_COPY: Record<ApprovalMode, { title: string; description: string }> =
  {
    auto: {
      title: "Auto",
      description:
        "The agent works on its own and only stops for what is risky. Deleting in a granted folder goes to the Trash, with Undo.",
    },
    manual: {
      title: "Manual",
      description:
        "Asks the first time for each kind of action and remembers until the end of the conversation.",
    },
    full: {
      title: "Full access",
      description:
        "The agent acts anywhere on this computer without asking. Team rules still apply.",
    },
  };

/**
 * The shield's panel (#625): the approval mode, what this conversation already allows, and the way
 * to every rule. The switch "Always ask…", Auto-review and the command selector left it — the mode
 * now says what they said, and the rules live in Settings.
 */
export function ConversationApprovals({
  threadId,
  agentId,
}: {
  threadId?: string;
  /**
   * The conversation's Bot, when there is exactly one (#667). The panel names and writes that Bot's
   * mode; read from the general one, a click in a conversation gave every agent Full access.
   */
  agentId?: string;
}) {
  const { t } = useTranslation();
  const router = useRouter({ warn: false });
  const inbox = useQuery(approvalInboxOptions());
  const preferences = useMutation(
    approvalPreferencesMutationOptions(queryClient),
  );
  const mode = approvalMode(inbox.data, agentId);
  const cap = inbox.data?.team?.modeCap;
  const choose = (next: ApprovalMode) => {
    if (next === mode) return;
    // The Bot's own choice (#667); without one Bot to name, the general mode, said as such below.
    preferences.mutate(
      agentId ? { botId: agentId, mode: next } : { mode: next },
    );
  };
  const error = inbox.error ?? preferences.error;

  return (
    <div className="flex flex-col" data-slot="conversation-approvals">
      <p className="px-2.5 pt-1.5 pb-1 font-medium text-muted-foreground text-xs">
        {t("Approval mode")}
      </p>
      <p className="px-2.5 pb-1.5 text-muted-foreground text-xs">
        {agentId
          ? t("Applies to this agent only.")
          : t("Applies to every agent.")}
      </p>
      <fieldset
        aria-label={t("Approval mode")}
        className="m-0 flex min-w-0 flex-col gap-0.5 border-0 p-0"
      >
        {(["auto", "manual", "full"] as const)
          .filter((value) => modeWithinCap(value, cap) === value)
          .map((value) => {
            const chosen = mode === value;
            return (
              <button
                aria-pressed={chosen}
                className={`flex w-full items-start gap-2.5 rounded-[10px] p-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-(--border-focus) ${
                  chosen ? "bg-accent" : "hover:bg-accent/60"
                }`}
                disabled={preferences.isPending}
                key={value}
                onClick={() => choose(value)}
                type="button"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-medium text-foreground text-sm leading-[20px]">
                    {t(MODE_COPY[value].title)}
                  </span>
                  <span className="text-pretty text-muted-foreground text-xs leading-[17px]">
                    {t(MODE_COPY[value].description)}
                  </span>
                </span>
                <IconCheck
                  aria-hidden="true"
                  className={`mt-0.5 size-3.5 shrink-0 ${
                    chosen ? "text-(--text-brand)" : "invisible"
                  }`}
                  stroke={2}
                />
              </button>
            );
          })}
      </fieldset>

      {threadId ? (
        <>
          <Separator className="my-2" />
          <section className="flex flex-col gap-1.5 px-2.5">
            <p className="font-medium text-muted-foreground text-xs">
              {t("Allowed in this conversation")}
            </p>
            <ConversationAllowances
              compact
              empty={
                <p className="text-muted-foreground text-xs">
                  {t("Nothing allowed here yet.")}
                </p>
              }
              threadId={threadId}
            />
          </section>
        </>
      ) : null}

      <div className="mt-1 px-2.5 pt-1 pb-1.5">
        <a
          className="rounded-sm font-medium text-(--text-brand) text-xs leading-[17px] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-(--border-focus)"
          href="/settings/approvals"
          onClick={(event) => {
            if (!router || event.metaKey || event.ctrlKey) return;
            event.preventDefault();
            void router.navigate({ to: "/settings/approvals" });
          }}
        >
          {t("View all rules")} <span aria-hidden="true">→</span>
        </a>
      </div>

      {error ? (
        <p className="px-2.5 text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}
    </div>
  );
}
