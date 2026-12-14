import { createFileRoute } from "@tanstack/react-router";
import { SettingsRedirect } from "@/components/settings/settings-redirect";

/** Admin's Single sign-on, now Settings › Single sign-on (#845). */
export const Route = createFileRoute("/_authed/admin/identity-providers")({
  component: () => <SettingsRedirect to="/settings/sso" />,
});
