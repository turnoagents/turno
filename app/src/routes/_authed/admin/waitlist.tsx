import { createFileRoute } from "@tanstack/react-router";
import { SettingsRedirect } from "@/components/settings/settings-redirect";

/** Admin's Waitlist and guests, now Settings › Invitations (#845). */
export const Route = createFileRoute("/_authed/admin/waitlist")({
  component: () => <SettingsRedirect to="/settings/invitations" />,
});
