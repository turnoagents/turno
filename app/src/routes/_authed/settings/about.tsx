import { createFileRoute } from "@tanstack/react-router";
import { AboutSettingsPage } from "@/components/settings/about-settings-page";

/** Settings › About and updates (#358, page 8). */
export const Route = createFileRoute("/_authed/settings/about")({
  component: AboutSettingsPage,
});
