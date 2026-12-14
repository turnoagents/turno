import type { LinkProps } from "@tanstack/react-router";
import type { Icon } from "@/components/ui/icon";
import { icons } from "@/lib/icons";

/*
 * The places of the workspace sidebar, as data (#300). Apart from the sidebar so that what names a
 * place (the sidebar's rows, the tabs' titles) reads one list and cannot drift.
 */

export type NavIcon = Parameters<typeof Icon>[0]["icon"];

/**
 * One row of the places list. The list is data, so a new tab or group of items (a "Business" tab
 * with folders, say) is one more entry in `navigationSections`, not new markup:
 *  - `link`: goes to a page, lit while it is the page;
 *  - `soon`: no page yet, drawn and says "Coming soon" (`expandable` adds the chevron);
 *  - `projects`: the page, with the chevron that opens the projects list.
 */
export type NavEntry =
  | {
      kind: "link";
      id: string;
      icon: NavIcon;
      label: string;
      to: LinkProps["to"];
      /** Lit only on this very page (Home is "/"). */
      exact?: boolean;
      /** The target name the first-run tour looks for (#504), when this row is one of its stops. */
      tour?: string;
    }
  | {
      kind: "soon";
      id: string;
      icon: NavIcon;
      label: string;
      expandable?: boolean;
    }
  | {
      kind: "projects";
      id: string;
      icon: NavIcon;
      label: string;
      to: LinkProps["to"];
    };

/** A group of rows. `label` is optional: the reference's group has none. */
export type NavSection = { id: string; label?: string; entries: NavEntry[] };

/**
 * The places of the reference, in its order. `to` resolves a route id to the app's own path.
 *
 * `pluginsTo` is the Plugins destination when a caller needs to override it; the sidebar leaves it
 * out, so Plugins opens Connections for everybody (#333).
 */
export function navigationSections(
  t: (key: string) => string,
  to: (id: string) => LinkProps["to"] | undefined,
  pluginsTo?: LinkProps["to"],
): NavSection[] {
  return [
    {
      id: "places",
      entries: [
        {
          kind: "link",
          id: "home",
          icon: icons.workspace.home,
          label: t("Home"),
          to: "/",
          exact: true,
        },
        {
          kind: "link",
          id: "tasks",
          icon: icons.workspace.tasks,
          label: t("Tasks"),
          to: to("tasks") ?? "/tasks/board",
          tour: "tasks",
        },
        {
          kind: "link",
          id: "routines",
          icon: icons.workspace.routines,
          label: t("Routines"),
          to: to("routines") ?? "/routines",
          tour: "routines",
        },
        {
          kind: "link",
          id: "calendar",
          icon: icons.workspace.calendar,
          label: t("Calendar"),
          to: "/calendar",
        },
        {
          kind: "link",
          id: "library",
          icon: icons.workspace.folder,
          label: t("Library"),
          to: "/library",
        },
        {
          kind: "link",
          id: "knowledge",
          icon: icons.navigation.knowledge,
          label: t("Knowledge"),
          to: to("knowledge") ?? "/knowledge",
        },
        {
          kind: "link",
          id: "connections",
          icon: icons.workspace.connections,
          label: t("Connections"),
          to: pluginsTo ?? to("connections") ?? "/connections",
          tour: "connections",
        },
        {
          kind: "projects",
          id: "projects",
          icon: icons.workspace.projects,
          label: t("Projects"),
          to: "/projects",
        },
      ],
    },
  ];
}
