import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Admin's landing page, now Settings › Overview, in the company scope (#358, page 9).
 *
 * The old address is where every Admin link and bookmark starts; it sends the person to the new
 * page rather than keeping a second copy of the grid. The Admin layout still guards the rest of
 * `/admin`.
 */
export const Route = createFileRoute("/_authed/admin/")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/company", replace: true });
  },
});
