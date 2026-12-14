import { createFileRoute, redirect } from "@tanstack/react-router";

/** Knowledge left Settings for the main navigation. The old address forwards to Documents. */
export const Route = createFileRoute("/_authed/settings/knowledge")({
  beforeLoad: () => {
    throw redirect({ to: "/knowledge/documents", replace: true });
  },
});
