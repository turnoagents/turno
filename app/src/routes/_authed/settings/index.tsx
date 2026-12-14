import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useIsMobile } from "@/hooks/use-mobile";

/**
 * `/settings` is the menu on a phone and Profile on a desktop (#358).
 *
 * The small delay before deciding is deliberate: `useIsMobile` is false on the first render, and a
 * redirect fired there took a phone straight to Profile before the frame could draw the menu. The
 * frame draws the menu on a phone at the root, so this page has nothing to draw there.
 */
function SettingsHome() {
  const mobile = useIsMobile();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted || mobile) return null;
  return <Navigate replace to="/settings/profile" />;
}

export const Route = createFileRoute("/_authed/settings/")({
  component: SettingsHome,
});
