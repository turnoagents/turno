import { createFileRoute } from "@tanstack/react-router";
import { PhoneSettingsPage } from "@/components/settings/computer-settings-page";

/** Settings › Phone (#845). */
export const Route = createFileRoute("/_authed/settings/phone")({
  component: PhoneSettingsPage,
});
