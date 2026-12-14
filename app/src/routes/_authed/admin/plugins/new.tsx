import { createFileRoute } from "@tanstack/react-router";
import { AddServerPage } from "@/components/connections/add-server-page";

/** Admin, Apps, Add custom MCP: the same form Connections offers, opened from the apps list. */
export const Route = createFileRoute("/_authed/admin/plugins/new")({
  component: () => <AddServerPage from="admin" />,
});
