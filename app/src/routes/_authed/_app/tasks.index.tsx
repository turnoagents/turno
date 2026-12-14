import { createFileRoute, redirect } from "@tanstack/react-router";

/** `/tasks` redirects to the Tasks board/list so direct visits never 404. */
export const Route = createFileRoute("/_authed/_app/tasks/")({
  beforeLoad: () => {
    throw redirect({ to: "/tasks/board" });
  },
});
