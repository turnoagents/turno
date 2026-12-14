import { createFileRoute } from "@tanstack/react-router";
import { BoardPanel } from "@/components/boards/board-panel";

export const Route = createFileRoute(
  "/_authed/_app/projects_/$projectId_/boards/$boardId",
)({
  component: ProjectBoardFullscreenRoute,
});

function ProjectBoardFullscreenRoute() {
  const params = Route.useParams() as { projectId: string; boardId: string };

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <div className="min-h-0 flex-1">
        <BoardPanel boardId={params.boardId} withTrail />
      </div>
    </div>
  );
}
