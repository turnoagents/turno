import { useQuery } from "@tanstack/react-query";
import { linkOptions } from "@tanstack/react-router";
import { parentLink } from "@/components/layout/parent-place";
import i18n from "@/i18n";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

export type BrokerDirectory = "composio" | "arcade";

/**
 * Where the pages that set up what Bots can reach live: under Admin in the team edition. In the
 * personal one, where there is no Admin, apps are part of Connections and the rest is under
 * Settings. Both render the same page components, so every link between those pages goes through
 * here rather than naming `/admin`.
 */
export function managePaths(edition: "team" | "personal") {
  if (edition === "personal") {
    return {
      /** What the list of apps is called where a back button names it. */
      pluginsLabel: "Connections",
      /*
       * Through `parentLink`, so the trail returns to the list with the search, the shelf and the
       * filter the person left it in rather than to the whole catalogue (#374). A first visit has
       * nothing to remember and gets the plain link.
       */
      plugins: () => parentLink("/connections"),
      plugin: (key: string) =>
        linkOptions({ to: "/connections/$key", params: { key } }),
      /*
       * The app's own page for both: every Bot has every tool of a connected app here, so there is
       * no page for one tool or one Bot. See `personal-defaults.ts` on the server.
       */
      pluginTool: (key: string, _tool: string) =>
        linkOptions({ to: "/connections/$key", params: { key } }),
      pluginBot: (key: string, _agentId: string) =>
        linkOptions({ to: "/connections/$key", params: { key } }),
      brokerDirectory: (directory: BrokerDirectory) =>
        directory === "composio"
          ? linkOptions({ to: "/connections/browse/composio" })
          : linkOptions({ to: "/connections/browse/arcade" }),
      skills: () => parentLink("/settings/skills"),
      newSkill: () => linkOptions({ to: "/settings/skills/new" }),
      skill: (slug: string) =>
        linkOptions({ to: "/settings/skills/$slug", params: { slug } }),
      // Under Settings, and linked from Connections beside the apps that use them. The keys are the
      // personal edition's second tab of Passwords and keys (#358), so the link opens it there.
      credentialsLabel: "Keys",
      credentials: () =>
        linkOptions({ to: "/settings/credentials", search: { tab: "chaves" } }),
      newCredential: () => linkOptions({ to: "/settings/credentials/new" }),
      computers: () => linkOptions({ to: "/settings/computer" }),
      /*
       * What the trail is called, on its page, in the sidebar and wherever another page sends a
       * person to it. Activity here, where one person reads what their own Bots did; Audit under
       * Admin, where an admin reviews everybody's Bots for policy. Two names, each kept the same
       * everywhere in its edition, so a page never reads "Audit" under a sidebar entry "Activity".
       */
      auditLabel: "Activity",
      audit: () => linkOptions({ to: "/settings/activity" }),
      /*
       * What a sentence calls the product itself. The person running OpenBot alone reads its name;
       * an admin reads "this deployment", the exact word Admin is allowed (see `openbot-copy`).
       * Mid-sentence; `atStart` capitalises it where it opens one.
       */
      deploymentName: i18n.t("OpenBot"),
      /** Which edition these paths are for, for the sentences that differ beyond a name. */
      edition: "personal" as const,
    };
  }
  return {
    pluginsLabel: "Plugins",
    plugins: () => parentLink("/admin/plugins"),
    plugin: (key: string) =>
      linkOptions({ to: "/admin/plugins/$key", params: { key } }),
    pluginTool: (key: string, tool: string) =>
      linkOptions({
        to: "/admin/plugins/$key/tools/$tool",
        params: { key, tool },
      }),
    pluginBot: (key: string, agentId: string) =>
      linkOptions({
        to: "/admin/plugins/$key/bots/$agentId",
        params: { key, agentId },
      }),
    brokerDirectory: (directory: BrokerDirectory) =>
      directory === "composio"
        ? linkOptions({ to: "/admin/plugins/composio" })
        : linkOptions({ to: "/admin/plugins/arcade" }),
    skills: () => parentLink("/admin/skills"),
    newSkill: () => linkOptions({ to: "/admin/skills/new" }),
    skill: (slug: string) =>
      linkOptions({ to: "/admin/skills/$slug", params: { slug } }),
    credentialsLabel: "Credentials",
    credentials: () => parentLink("/admin/credentials"),
    newCredential: () => linkOptions({ to: "/admin/credentials/new" }),
    computers: () => linkOptions({ to: "/admin/computers" }),
    auditLabel: "Audit",
    audit: () => linkOptions({ to: "/admin/audit" }),
    deploymentName: i18n.t("this deployment"),
    edition: "team" as const,
  };
}

/** A name from these paths at the start of a sentence: "This deployment", and "OpenBot" as it is. */
export function atStart(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export type ManagePaths = ReturnType<typeof managePaths>;

/**
 * Where an app's address goes in the personal edition, given what followed `/plugins` in its old
 * address: the same page under Connections, with the directories under `/connections/browse`.
 */
export function personalAppsAddress(rest: string): string {
  const path = rest.replace(/^\/+|\/+$/g, "");
  if (path === "composio" || path === "arcade")
    return `/connections/browse/${path}`;
  return path ? `/connections/${path}` : "/connections";
}

/** Each other Admin page the personal edition keeps, and where it is now. */
const MOVED: readonly (readonly [admin: string, settings: string])[] = [
  ["/admin/skills", "/settings/skills"],
  ["/admin/computers", "/settings/computer"],
];

/**
 * Where an old Admin address goes in the personal edition: an app's page under Connections, the
 * same page under Settings with whatever followed it (`/admin/credentials/new` keeps `/new`), or
 * Settings itself for a page the personal edition does not have.
 */
export function personalAdminRedirect(pathname: string): string {
  if (pathname === "/admin/plugins" || pathname.startsWith("/admin/plugins/"))
    return personalAppsAddress(pathname.slice("/admin/plugins".length));
  /*
   * The two that became tabs (#358): the list opens on the tab that holds what the address asked
   * for, and a page under it (`/admin/credentials/new`) keeps its own address.
   */
  if (pathname === "/admin/credentials")
    return "/settings/credentials?tab=chaves";
  if (pathname.startsWith("/admin/credentials/"))
    return `/settings/credentials${pathname.slice("/admin/credentials".length)}`;
  if (pathname === "/admin/audit" || pathname.startsWith("/admin/audit/"))
    return "/settings/activity?tab=atividade";
  for (const [admin, settings] of MOVED) {
    if (pathname === admin || pathname.startsWith(`${admin}/`)) {
      return `${settings}${pathname.slice(admin.length)}`.replace(/\/$/, "");
    }
  }
  return "/settings";
}

/**
 * The paths for this deployment. The edition is read once per page load and cached for good, so
 * this is a lookup, not a request; until it answers, the team edition's paths, which are what every
 * deployment from before the switch has.
 */
export function useManagePaths(): ManagePaths {
  const { data } = useQuery(deploymentCapabilitiesQueryOptions());
  return managePaths(data?.edition ?? "team");
}
