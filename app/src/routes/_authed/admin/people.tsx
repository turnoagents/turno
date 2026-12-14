import { createFileRoute } from "@tanstack/react-router";
import { SettingsRedirect } from "@/components/settings/settings-redirect";

/** Admin's People, now Settings › People (#845). */
export const Route = createFileRoute("/_authed/admin/people")({
  component: () => <SettingsRedirect to="/settings/people" />,
});
