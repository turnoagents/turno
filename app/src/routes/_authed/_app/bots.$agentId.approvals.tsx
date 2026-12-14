import { createFileRoute } from "@tanstack/react-router";
import { BotApprovalRules } from "@/components/approvals/bot-rules";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/approvals")({
  component: RouteComponent,
});

function RouteComponent() {
  const { agentId } = Route.useParams();
  return <ApprovalRulesPage agentId={agentId} />;
}

export function ApprovalRulesPage({ agentId }: { agentId: string }) {
  return (
    <BotSubpage
      agentId={agentId}
      description="Choose which actions this agent can take without your approval."
      title="Approval rules"
    >
      {(agent) => <BotApprovalRules agentId={agent.id} />}
    </BotSubpage>
  );
}
