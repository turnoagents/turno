import { createFileRoute } from "@tanstack/react-router";
import { AppearanceSettingsPage } from "@/components/settings/profile-settings";

/** Settings › Appearance (#845). */
export const Route = createFileRoute("/_authed/settings/appearance")({
  component: AppearanceSettingsPage,
});
