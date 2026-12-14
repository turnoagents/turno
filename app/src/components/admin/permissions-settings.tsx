import { CapabilitiesSection } from "@/components/admin/controls/capabilities-section";

/**
 * THE CONTENT of Admin Permissions, without its Settings shell (#358).
 *
 * The old `/admin/permissions` route renders it under `SettingsPage`; the new People and access
 * page embeds the same component, so the capability rules are read and saved by one screen only.
 */
export function PermissionsSettings() {
  return <CapabilitiesSection />;
}
