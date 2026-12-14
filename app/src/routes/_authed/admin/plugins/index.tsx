import { createFileRoute } from "@tanstack/react-router";
import { PluginsListPage } from "@/components/manage/plugins-list-page";

export const Route = createFileRoute("/_authed/admin/plugins/")({
  component: AdminPluginsPage,
});

/** The apps and servers, then the allowlist of MCP servers Bots may call. */
function AdminPluginsPage() {
  return <PluginsListPage />;
}
