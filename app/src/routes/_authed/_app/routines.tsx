import { createFileRoute } from "@tanstack/react-router";
import {
  RoutinesScreen,
  type RoutinesSearch,
} from "@/components/routines/routines-screen";
import { searchTextEntry } from "@/lib/search-text";

/**
 * Every routine the person has, across all their Bots: one place to find scheduled work and to set
 * some up.
 *
 * `_authed/_app`, not Admin: a routine is something anybody has, the same way a skill is. It is
 * scoped to the signed-in person on every read and write, not to the deployment.
 *
 * THE COLUMN IS IN THE ADDRESS (#697): `?new` opens New routine and `?routine=<id>` opens that
 * routine, with `?tab=history` for the second tab. A link to a routine works, and Back closes the
 * column. `/routines/new` still redirects here, so the clock beside a message box and a Bot's own
 * page keep their way in.
 */
export const Route = createFileRoute("/_authed/_app/routines")({
  validateSearch: (search: Record<string, unknown>): RoutinesSearch => ({
    ...(search.new === true || search.new === "true" ? { new: true } : {}),
    ...searchTextEntry("routine", search.routine),
    ...searchTextEntry("agentId", search.agentId),
    ...searchTextEntry("channelId", search.channelId),
    ...(search.tab === "history" ? { tab: "history" as const } : {}),
    ...(search.edit === true || search.edit === "true" ? { edit: true } : {}),
    ...(search.view === "flow" ? { view: "flow" as const } : {}),
  }),
  component: RoutinesRoute,
});

function RoutinesRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <RoutinesScreen
      onSearchChange={(next) => {
        void navigate({ search: next });
      }}
      search={search}
    />
  );
}
