import { createFileRoute, Outlet } from "@tanstack/react-router";
import { SettingsInFrame } from "@/components/settings/settings-frame";

export const Route = createFileRoute("/_authed/settings")({
  component: SettingsLayout,
});

/** Exported for its own test: the frame and the column are what #120 is about. */
function SettingsLayout() {
  return (
    <SettingsInFrame>
      <Outlet />
    </SettingsInFrame>
  );
}
