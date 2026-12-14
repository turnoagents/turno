import { createFileRoute } from "@tanstack/react-router";
import { AgentKnowledgePage } from "@/components/knowledge/agent-knowledge-page";

/** A Bot's own page for the company bases it may consult. */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/knowledge")({
  component: RouteComponent,
});

function RouteComponent() {
  return <AgentKnowledgePage agentId={Route.useParams().agentId} />;
}
