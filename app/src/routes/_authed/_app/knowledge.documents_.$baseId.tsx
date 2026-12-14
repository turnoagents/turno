import { createFileRoute } from "@tanstack/react-router";
import { KnowledgeBasePage } from "@/components/knowledge/base-page";

/** Knowledge › Documents › one base. */
export const Route = createFileRoute(
  "/_authed/_app/knowledge/documents_/$baseId",
)({
  component: RouteComponent,
});

function RouteComponent() {
  return <KnowledgeBasePage baseId={Route.useParams().baseId} />;
}
