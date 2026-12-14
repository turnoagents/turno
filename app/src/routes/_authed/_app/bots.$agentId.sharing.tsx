import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { SharingSections } from "@/components/bot-profile/sharing";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/sharing")({
  component: RouteComponent,
});

function RouteComponent() {
  const { agentId } = Route.useParams();
  return <SharingPage agentId={agentId} />;
}

export function SharingPage({ agentId }: { agentId: string }) {
  return (
    <BotSubpage
      agentId={agentId}
      description="Choose who can use this agent. Each person’s conversations with it are private."
      title="Sharing"
    >
      {(agent) => <SharingSections agent={agent} />}
    </BotSubpage>
  );
}
