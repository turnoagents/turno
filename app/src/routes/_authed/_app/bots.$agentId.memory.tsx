import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { MemorySources } from "@/components/memory/sources";
import { ProactiveResearchSettings } from "@/components/suggestions/proactive-panel";
import { deploymentOffersMemory } from "@/lib/deployment/queries";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/memory")({
  /*
   * Every edition has memory now (#547); the guard remains for a server that answers none, and an
   * old link there opens What it can do, which holds the check-ins in that case.
   */
  beforeLoad: async ({ context, params }) => {
    if (!(await deploymentOffersMemory(context.queryClient))) {
      throw redirect({
        to: "/bots/$agentId/access",
        params: { agentId: params.agentId },
        replace: true,
      });
    }
  },
  component: RouteComponent,
});

function RouteComponent() {
  const { agentId } = Route.useParams();
  return <MemoryPage agentId={agentId} />;
}

export function MemoryPage({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  return (
    <BotSubpage
      agentId={agentId}
      description="Choose which apps this agent learns from and manage its check-ins."
      title="Memory sources"
    >
      {(agent) => (
        <>
          <p className="mt-6 text-muted-foreground text-sm">
            {t("What your agents remember about you is in")}{" "}
            <Link
              className="underline underline-offset-4"
              to="/knowledge/memory"
            >
              {t("Knowledge › Memories")}
            </Link>
            .
          </p>
          <MemorySources agentId={agent.id} />
          <ProactiveResearchSettings agentId={agent.id} />
        </>
      )}
    </BotSubpage>
  );
}
