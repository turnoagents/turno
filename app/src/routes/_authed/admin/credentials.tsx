import { createFileRoute } from "@tanstack/react-router";
import { SettingsRedirect } from "@/components/settings/settings-redirect";

/**
 * Admin's Credentials, now Settings › Passwords and logins (#empresa).
 */
export const Route = createFileRoute("/_authed/admin/credentials")({
  component: () => <SettingsRedirect hash="empresa" to="/settings/passwords" />,
});
