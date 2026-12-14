import { createFileRoute } from "@tanstack/react-router";
import { ProfileSettings } from "@/components/settings/profile-settings";

/** Profile and preferences at its own address, so the phone's menu at `/settings` can open it. */
export const Route = createFileRoute("/_authed/settings/profile")({
  component: ProfileSettings,
});
