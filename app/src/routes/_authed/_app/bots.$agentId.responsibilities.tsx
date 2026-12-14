import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { BotResponsibilities } from "@/components/responsibilities/responsibilities";

export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/responsibilities",
)({
  component: RouteComponent,
});

function RouteComponent() {
  const { agentId } = Route.useParams();
  return <ResponsibilitiesPage agentId={agentId} />;
}

export function ResponsibilitiesPage({ agentId }: { agentId: string }) {
  return (
    <BotSubpage
      agentId={agentId}
      description="Review this agent’s ongoing goals, what triggered each run, and its results."
      title="Goals"
    >
      {(agent) => <BotResponsibilities agentId={agent.id} />}
    </BotSubpage>
  );
}
