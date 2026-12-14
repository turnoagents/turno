import { createFileRoute, redirect } from "@tanstack/react-router";

/** There is no Capabilities page any more: Skills and Knowledge are each in the navigation. */
export const Route = createFileRoute("/_authed/_app/capabilities/")({
  beforeLoad: () => {
    throw redirect({ to: "/skills", replace: true });
  },
});
