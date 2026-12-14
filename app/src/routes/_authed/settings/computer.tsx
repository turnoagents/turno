import { createFileRoute } from "@tanstack/react-router";
import { ComputerSettingsPage } from "@/components/settings/computer-settings-page";

/** Settings › Computer and phone (#358, page 5). */
export const Route = createFileRoute("/_authed/settings/computer")({
  component: ComputerSettingsPage,
});
