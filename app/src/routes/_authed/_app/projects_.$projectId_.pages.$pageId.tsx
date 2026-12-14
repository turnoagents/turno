import { createFileRoute } from "@tanstack/react-router";
import { PageScreen } from "@/components/pages/page-screen";

export const Route = createFileRoute(
  "/_authed/_app/projects_/$projectId_/pages/$pageId",
)({
  component: ProjectPageRoute,
});

function ProjectPageRoute() {
  const { projectId, pageId } = Route.useParams();
  return <PageScreen key={pageId} pageId={pageId} projectId={projectId} />;
}
