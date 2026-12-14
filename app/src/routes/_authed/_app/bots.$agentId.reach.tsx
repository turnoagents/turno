import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { ReachingYou } from "@/components/delivery/reaching-you";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/reach")({
  component: RouteComponent,
});

function RouteComponent() {
  const { agentId } = Route.useParams();
  return <ReachPage agentId={agentId} />;
}

export function ReachPage({ agentId }: { agentId: string }) {
  return (
    <BotSubpage
      agentId={agentId}
      description="Continue a conversation with this agent in Slack, Microsoft Teams, or by text message."
      title="Reaching you"
    >
      {(agent) => <ReachingYou agentId={agent.id} />}
    </BotSubpage>
  );
}
