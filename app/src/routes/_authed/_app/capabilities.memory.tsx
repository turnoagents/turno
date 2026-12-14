import { createFileRoute, redirect } from "@tanstack/react-router";

/** Memory moved under Knowledge. The old address forwards there. */
export const Route = createFileRoute("/_authed/_app/capabilities/memory")({
  beforeLoad: () => {
    throw redirect({ to: "/knowledge/memory", replace: true });
  },
});
