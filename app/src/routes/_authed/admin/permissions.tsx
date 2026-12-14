import { createFileRoute } from "@tanstack/react-router";
import { SettingsRedirect } from "@/components/settings/settings-redirect";

/** Admin's Permissions, now Settings › Permissions (#845). */
export const Route = createFileRoute("/_authed/admin/permissions")({
  component: () => <SettingsRedirect to="/settings/permissions" />,
});
