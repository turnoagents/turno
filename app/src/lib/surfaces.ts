import type { LinkProps } from "@tanstack/react-router";
import type { AppIcon } from "@/lib/icons";

/**
 * A surface of the workspace: a place of its own with its own navigation (a dashboard, a brand
 * manual, a website), listed in the sidebar under "Business". The list is configuration, so a
 * client's surfaces are entries here and not markup. Business (#305) is where they come from.
 */
export type Surface = {
  id: string;
  label: string;
  /** The one line under the name on the Business page. */
  description?: string;
  icon?: AppIcon;
  to: LinkProps["to"];
  /** When the area last changed, for "Updated 2 h ago"; absent draws no status. */
  updatedAt?: string | null;
  /** The tint of the area's icon on the Business page. */
  tone?: "info" | "success" | "warning" | "danger";
  /** Kept at the top under the "Pinned" filter. */
  pinned?: boolean;
};

/** The surfaces of this workspace. None yet: the sidebar shows no Business row until there is one. */
export const workspaceSurfaces: readonly Surface[] = [];
