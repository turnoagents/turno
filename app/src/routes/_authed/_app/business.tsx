import { createFileRoute } from "@tanstack/react-router";
import { BusinessPage } from "@/components/edition/business-page";

/** Design System v1.1, §7: the client's areas, opened by the sidebar's Business row. */
export const Route = createFileRoute("/_authed/_app/business")({
  component: BusinessPage,
});
