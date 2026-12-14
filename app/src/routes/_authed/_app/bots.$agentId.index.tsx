import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { AgentMissingConnections } from "@/components/agents/agent-missing-connections";
import { ManageSection } from "@/components/bot-profile/manage";
import { BotProfile } from "@/components/bot-profile/profile";
import { BotSettingsRows } from "@/components/bot-profile/settings-rows";
import { useBot } from "@/components/bot-profile/use-bot-reads";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { parentLink } from "@/components/layout/parent-place";
import { LearnedSkills } from "@/components/learning/hermes-learning";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { AgentBudgetCard } from "@/components/usage/agent-budget-card";
import { useOffersHermesLearning } from "@/lib/deployment/queries";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/")({
  /*
   * `connect`: the apps a ready-made agent uses, comma-separated, as the gallery passes them after
   * install. Only decides which "Conectar <app>" lines show; nothing is connected by arriving here.
   */
  validateSearch: z.object({ connect: z.string().max(400).optional() }),
  component: BotProfilePage,
});

function BotProfilePage() {
  const { connect } = Route.useSearch();
  return (
    <BotProfileScreen agentId={Route.useParams().agentId} connect={connect} />
  );
}

/** The page itself, apart from the route, so a test can draw it for any Bot. */
export function BotProfileScreen({
  agentId,
  connect,
}: {
  agentId: string;
  connect?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const agent = useBot(agentId);
  const hermes = useOffersHermesLearning();
  const toRoster = () => void navigate({ to: "/bots" });
  return (
    <PageShell
      backButton={{ label: t("Agents"), linkProps: parentLink("/bots") }}
      width="wide"
      // No description: the Bot's own role, under its orb just below, says what this page is about.
      title={agent.data?.name ?? t("Agent")}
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
        <>
          <BotProfile
            agent={agent.data}
            apps={
              <AgentMissingConnections
                apps={connect ? connect.split(",").filter(Boolean) : []}
              />
            }
            manage={
              <ManageSection
                agent={agent.data}
                onDeleted={toRoster}
                onDuplicated={(copyId) =>
                  void navigate({
                    params: { agentId: copyId },
                    search: { connect },
                    to: "/bots/$agentId",
                  })
                }
                onHidden={toRoster}
              />
            }
            settings={
              <>
                <BotSettingsRows agent={agent.data} />
                <AgentBudgetCard agentId={agent.data.id} />
              </>
            }
          />
          {hermes ? (
            <PageSection title={t("What it learned")}>
              <LearnedSkills agentId={agent.data.id} />
            </PageSection>
          ) : null}
        </>
      )}
    </PageShell>
  );
}
