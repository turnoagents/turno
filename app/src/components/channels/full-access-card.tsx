import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import type { AgentOption } from "@/components/channels/composer/triggers";
import {
  decideFullAccessMutationOptions,
  endFullAccessMutationOptions,
  fullAccessStateOptions,
} from "@/lib/conversation/full-access";
import { queryClient } from "@/query-client";

const MODE_NAME = { auto: "Auto", manual: "Manual", full: "Full access" };

/**
 * #744 — the agent asked for Full Access in this conversation (Figma 💬 Conversa, 254:413734,
 * frames 1–3). Drawn above the composer:
 * - `pending`: who asks and why, "Not now" and "Allow in this conversation";
 * - `blocked_by_admin`: the same card, naming who can unlock it, with "Got it";
 * - approved: one line saying it is on, with "End now".
 * A denial or an end leaves nothing behind. The decision is the server's to enforce.
 */
export function FullAccessCard({
  threadId,
  agent,
}: {
  threadId: string;
  agent: AgentOption;
}) {
  const { t } = useTranslation();
  const state = useQuery(fullAccessStateOptions(threadId, agent.id));
  const decide = useMutation(decideFullAccessMutationOptions(queryClient));
  const end = useMutation(endFullAccessMutationOptions(queryClient));
  const [dismissed, setDismissed] = useState<string | null>(null);

  const request = state.data?.request;
  if (!state.data || !request) return null;

  if (state.data.active)
    return (
      <div
        className="flex w-full items-center gap-1.5 px-1 pb-2 text-[12px] leading-[15px]"
        data-slot="full-access-on"
      >
        <span className="text-muted-foreground">
          {t(
            "You allowed Full access for {{name}} in this conversation. Goes back to {{mode}} when the conversation ends.",
            {
              name: agent.name,
              mode: t(MODE_NAME[state.data.previousMode]),
            },
          )}
        </span>
        <button
          className="shrink-0 font-medium text-(--app-active-ink) hover:underline disabled:opacity-60"
          disabled={end.isPending}
          onClick={() => end.mutate({ threadId, botId: agent.id })}
          type="button"
        >
          {t("End now")}
        </button>
      </div>
    );

  const blocked = request.status === "blocked_by_admin";
  if (request.status !== "pending" && !blocked) return null;
  if (blocked && dismissed === request.id) return null;

  const blocker = request.blockedByAdmin;
  const detail = blocked
    ? blocker?.adminName
      ? t(
          "Only {{admin}}, who manages the company's Turno, can allow it. Today the agents' limit is {{mode}}.",
          {
            admin: blocker.adminName,
            mode: t(MODE_NAME[blocker.modeCap]),
          },
        )
      : t(
          "Only the person who manages the company's Turno can allow it. Today the agents' limit is {{mode}}.",
          { mode: t(MODE_NAME[blocker?.modeCap ?? "auto"]) },
        )
    : t("{{reason}} Goes back to {{mode}} when the conversation ends.", {
        reason: sentence(request.reason),
        mode: t(MODE_NAME[request.previousMode]),
      });

  const deciding = decide.isPending;
  const send = (decision: "allow" | "deny") =>
    decide.mutate({
      requestId: request.id,
      decision,
      threadId,
      botId: agent.id,
    });

  return (
    <div className="w-full pb-2" data-slot="full-access-card">
      <div
        aria-live="polite"
        className="flex min-h-[52px] w-full items-center gap-2.5 rounded-2xl border border-border bg-(--tint-warning) py-2 pr-2 pl-3 max-sm:flex-wrap"
        role="status"
      >
        <AgentFace
          imageUrl={agent.avatarImageUrl}
          name={agent.name}
          seed={agent.avatarSeed}
          size={24}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="font-semibold text-[13px] text-foreground leading-4">
            {t("{{name}} asks for Full access in this conversation", {
              name: agent.name,
            })}
          </span>
          <span className="text-[12px] text-muted-foreground leading-[15px] text-pretty">
            {detail}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2 max-sm:ml-[34px]">
          {blocked ? (
            <button
              className="h-[34px] rounded-full border border-border bg-background px-3.5 font-medium text-[13px] text-foreground hover:bg-muted"
              onClick={() => setDismissed(request.id)}
              type="button"
            >
              {t("Got it")}
            </button>
          ) : (
            <>
              <button
                className="h-[34px] rounded-full border border-border bg-background px-3.5 font-medium text-[13px] text-foreground hover:bg-muted disabled:opacity-60"
                disabled={deciding}
                onClick={() => send("deny")}
                type="button"
              >
                {t("Not now")}
              </button>
              <button
                className="h-[34px] rounded-full bg-foreground px-3.5 font-medium text-[13px] text-background hover:bg-foreground/90 disabled:opacity-60"
                disabled={deciding}
                onClick={() => send("allow")}
                type="button"
              >
                {t("Allow in this conversation")}
              </button>
            </>
          )}
        </div>
      </div>
      {decide.isError ? (
        <p className="px-1 pt-1 text-[12px] text-destructive" role="alert">
          {decide.error.message}
        </p>
      ) : null}
    </div>
  );
}

/** The agent's reason as one sentence: capital first, full stop last. */
function sentence(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const first = trimmed[0]?.toUpperCase() + trimmed.slice(1);
  return /[.!?…]$/.test(first) ? first : `${first}.`;
}
