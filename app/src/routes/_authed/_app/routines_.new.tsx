import { createFileRoute, Navigate } from "@tanstack/react-router";
import { searchTextEntry } from "@/lib/search-text";

/**
 * New routine used to be a screen of its own. It is the Routines tab's column now (#697), so every
 * old link — a Bot's page, the clock beside a conversation's message box, a bookmark — lands on the
 * tab with the column already open, and the Bot and conversation it carried still preselect.
 */
export const Route = createFileRoute("/_authed/_app/routines_/new")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { agentId?: string; channelId?: string } => ({
    ...searchTextEntry("agentId", search.agentId),
    ...searchTextEntry("channelId", search.channelId),
  }),
  component: NewRoutineRedirect,
});

function NewRoutineRedirect() {
  const { agentId, channelId } = Route.useSearch();
  return (
    <Navigate
      replace
      search={{ new: true, agentId, channelId }}
      to="/routines"
    />
  );
}
