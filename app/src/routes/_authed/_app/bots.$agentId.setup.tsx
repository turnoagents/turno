import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { SetupSections } from "@/components/bot-profile/setup";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/setup")({
  component: RouteComponent,
});

function RouteComponent() {
  const { agentId } = Route.useParams();
  return <SetupPage agentId={agentId} />;
}

export function SetupPage({ agentId }: { agentId: string }) {
  return (
    <BotSubpage
      agentId={agentId}
      description="Edit this agent’s profile, visibility, and runtime settings."
      title="Setup"
    >
      {(agent) => <SetupSections agent={agent} />}
    </BotSubpage>
  );
}
