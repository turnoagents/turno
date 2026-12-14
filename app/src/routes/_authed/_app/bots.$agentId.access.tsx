import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { BotApprovalRules } from "@/components/approvals/bot-rules";
import { AccessSections } from "@/components/bot-profile/access";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { BotResponsibilities } from "@/components/responsibilities/responsibilities";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/access")({
  component: RouteComponent,
});

/**
 * Skills and access. In the personal edition this is "What it can do", one page instead of five:
 * what it can use, what it asks you before doing, and the goals it works on. Check-ins are on the
 * Bot's Memory page, in both editions since the personal one keeps memory too (#547).
 */
function RouteComponent() {
  const { agentId } = Route.useParams();
  return <AccessPage agentId={agentId} />;
}

export function AccessPage({ agentId }: { agentId: string }) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  return (
    <BotSubpage
      agentId={agentId}
      description={
        personal
          ? "Manage what this agent can use, what it asks you before doing, and what it works on."
          : "Manage the skills, apps, and other agents this agent can use."
      }
      title={personal ? "What it can do" : "Skills and access"}
    >
      {(agent) => (
        <>
          <AccessSections agent={agent} />
          {personal ? (
            <>
              <BotApprovalRules agentId={agent.id} />
              <BotResponsibilities agentId={agent.id} />
            </>
          ) : null}
        </>
      )}
    </BotSubpage>
  );
}
