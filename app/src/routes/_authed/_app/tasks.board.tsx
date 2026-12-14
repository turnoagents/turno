import { createFileRoute } from "@tanstack/react-router";
import { BoardPage } from "@/components/tasks/board/board-page";

export const Route = createFileRoute("/_authed/_app/tasks/board")({
  /** `?project=` is the project the board shows; `?card=` the card whose panel is open. */
  validateSearch: (
    search: Record<string, unknown>,
  ): { project?: string; card?: string } => ({
    ...(typeof search.project === "string" && search.project !== ""
      ? { project: search.project }
      : {}),
    ...(typeof search.card === "string" && search.card !== ""
      ? { card: search.card }
      : {}),
  }),
  component: BoardPage,
});
