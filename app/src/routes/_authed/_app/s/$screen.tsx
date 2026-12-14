import { createFileRoute, Navigate } from "@tanstack/react-router";

/*
 * The addresses screens used to live at when the app carried more than one look (#397). A link to
 * them still works: Routines is a page of its own, and Memories is the first tab of Knowledge.
 * Anything else goes home rather than to an empty page.
 */
export function oldScreenDestination(screen: string): string {
  if (screen === "routines") return "/routines";
  if (screen === "memories") return "/knowledge/memory";
  return "/";
}

export const Route = createFileRoute("/_authed/_app/s/$screen")({
  component: OldScreen,
});

function OldScreen() {
  const { screen } = Route.useParams();
  return <Navigate replace to={oldScreenDestination(screen)} />;
}
