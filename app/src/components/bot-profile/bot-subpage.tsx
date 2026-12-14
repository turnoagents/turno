import { useQuery } from "@tanstack/react-query";
import type * as React from "react";
import { useTranslation } from "react-i18next";
import { PageShell } from "@/components/layout/page-shell";
import { parentLink } from "@/components/layout/parent-place";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";

/**
 * The frame of every `/bots/$agentId/<area>` page: back to the Bot by name, then the area.
 *
 * One frame so each area page is only its own rows, and so a Bot the person cannot reach says so in
 * the same words everywhere.
 */
export function BotSubpage({
  agentId,
  title,
  description,
  action,
  children,
}: {
  agentId: string;
  title: string;
  description: string;
  /** The area's one primary verb, on the title's baseline. */
  action?: React.ReactNode;
  children: (agent: AgentProfile) => React.ReactNode;
}) {
  const { t } = useTranslation();
  const agent = useQuery(agentQueryOptions(agentId));
  return (
    <PageShell
      action={action}
      backButton={{
        label: agent.data?.name ?? t("Agent"),
        linkProps: parentLink("/bots/$agentId", { agentId }),
      }}
      description={t(description)}
      title={t(title)}
    >
      {agent.isPending ? (
        <LoadingRows className="mt-6" rows={4} />
      ) : agent.error ? (
        <LoadError
          className="mt-6"
          message={t(
            "Couldn't open this agent. It may not be shared with you.",
          )}
          onRetry={() => void agent.refetch()}
          retrying={agent.isFetching}
        />
      ) : (
        children(agent.data)
      )}
    </PageShell>
  );
}
