import { createFileRoute } from "@tanstack/react-router";
import { NotificationsSettingsPage } from "@/components/settings/profile-settings";

/** Settings › Notifications (#845). */
export const Route = createFileRoute("/_authed/settings/notifications")({
  component: NotificationsSettingsPage,
});
