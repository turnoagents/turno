import { useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { type AppIcon, icons } from "@/lib/icons";

/**
 * Where a person can go in OpenBot, in one list.
 *
 * OpenBot's own sidebar draws it, and so does every skin that replaces the sidebar, so a destination
 * added here reaches every frame at once. One left out of a frame's own copy would simply be
 * missing from that skin, with nothing failing to say so.
 *
 * `section` says where OpenBot's sidebar puts each entry: `primary` destinations sit in its footer,
 * `account` ones in the menu under the person's name. A skin may group them its own way.
 *
 * Bots, Routines, Skills, Knowledge and Connections are each somebody's own. Routines are the work
 * your Bots do on a schedule, every Bot's on one page. Skills are what they know how to do;
 * Knowledge is what they know, in two tabs: what they remember about you, and your documents;
 * Connections are the apps a Bot reaches as you. There is no Capabilities page: it held two things
 * and a third that only redirected. Settings is the one place for everything else, yours and, for an
 * administrator, the company's (`components/settings/settings-sidebar.tsx`).
 */
export type NavigationItem =
  | {
      kind?: undefined;
      id:
        | "tasks"
        | "bots"
        | "routines"
        | "skills"
        | "knowledge"
        | "connections"
        | "settings";
      label: string;
      to:
        | "/tasks/board"
        | "/bots"
        | "/routines"
        | "/skills"
        | "/knowledge"
        | "/connections"
        | "/settings";
      icon: AppIcon;
      section: "primary" | "account";
      /** Admin routes are guarded on the server; the entry is hidden from people who cannot open them. */
      adminOnly?: boolean;
    }
  | {
      /**
       * Not a page: the personal edition's list of team features, opened as a dialog where Admin
       * would be. See `components/edition/team-features-dialog.tsx`, which every frame draws it
       * through.
       */
      kind: "dialog";
      id: "team-features";
      label: string;
      icon: AppIcon;
      section: "account";
    };

/** An entry that is a page. Bots, Capabilities, Connections and Settings always are. */
export type NavigationLink = Extract<NavigationItem, { to: string }>;

export function isNavigationLink(item: NavigationItem): item is NavigationLink {
  return item.kind !== "dialog";
}

export const NAVIGATION: readonly NavigationItem[] = [
  {
    id: "tasks",
    label: "Tasks",
    to: "/tasks/board",
    icon: icons.navigation.tasks,
    section: "primary",
  },
  {
    id: "bots",
    label: "Agents",
    to: "/bots",
    icon: icons.navigation.bots,
    section: "primary",
  },
  {
    id: "routines",
    label: "Routines",
    to: "/routines",
    icon: icons.navigation.routines,
    section: "primary",
  },
  {
    id: "skills",
    label: "Skills",
    to: "/skills",
    icon: icons.navigation.skills,
    section: "primary",
  },
  {
    id: "knowledge",
    label: "Knowledge",
    to: "/knowledge",
    icon: icons.navigation.knowledge,
    section: "primary",
  },
  {
    id: "connections",
    label: "Connections",
    to: "/connections",
    icon: icons.navigation.connections,
    section: "primary",
  },
  {
    id: "settings",
    label: "Settings",
    to: "/settings",
    icon: icons.navigation.settings,
    section: "account",
  },
];

/**
 * The destinations this person may open, in order. Settings holds the company's pages too, behind
 * the administrator's own group, so no entry here is for administrators only. The personal edition
 * has no Admin: the team features entry takes its place (drawn by the sidebar, not listed here).
 */
export function navigationFor(
  _role: string | undefined,
  _edition: "team" | "personal" = "team",
): readonly NavigationItem[] {
  return NAVIGATION;
}

/** `navigationFor` the signed-in person, on this deployment's edition. */
export function useNavigationItems(): readonly NavigationItem[] {
  const { data: user } = useQuery(currentUserQueryOptions());
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  return navigationFor(user?.role, capabilities?.edition ?? "team");
}
