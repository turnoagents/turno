import {
  IconArrowLeft,
  IconBell,
  IconBook,
  IconBrain,
  IconBrandWhatsapp,
  IconBrowser,
  IconBuildingBank,
  IconBulb,
  IconChecks,
  IconCode,
  IconCoin,
  IconDeviceDesktop,
  IconDevices,
  IconFileImport,
  IconFolder,
  IconHistory,
  IconInfoCircle,
  IconKey,
  IconLayoutGrid,
  IconListCheck,
  IconListDetails,
  IconLock,
  IconLockAccess,
  IconMessages,
  IconPuzzle,
  IconRadar,
  IconSchool,
  IconSettings,
  IconShieldCheck,
  IconSlash,
  IconSparkles,
  IconUserPlus,
  IconUsers,
  IconZoomQuestion,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions } from "@tanstack/react-router";
import type * as React from "react";
import { useTranslation } from "react-i18next";
import { UpdateDot } from "@/components/layout/update-dot";
import { usePendingLearnedCount } from "@/components/learning/hermes-learning";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  deploymentCapabilitiesQueryOptions,
  offersHermesLearning,
  offersIntelligence,
  workspaceModeOf,
} from "@/lib/deployment/queries";
import { useIsSolo } from "@/lib/deployment/use-solo";
import { desktopShell } from "@/lib/desktop/shell";
import { managePaths } from "@/lib/manage-paths";
import { mayOpenSetup, setupChecklistQueryOptions } from "@/lib/setup/queries";
import {
  SETTINGS_GROUPS as FLAT_SETTINGS_GROUPS,
  type SettingsGroupDef,
  type SettingsPageDef,
  visibleSettingsPages,
} from "./settings-pages";

const appLinkOptions = { to: "/" } satisfies LinkOptions;

export type SettingsSidebarItem = {
  /**
   * Whether this entry lights only on its own route.
   *
   * On for an entry whose path is a prefix of another's, which is the only reason to want it. Off
   * everywhere else, so an entry stays lit on the pages beneath it.
   */
  exact?: boolean;
  /** Shown only inside OpenBot Desktop, which is what the page reads from. */
  desktopOnly?: boolean;
  /** Developer surface: kept out of the navigation of a built app. */
  devOnly?: boolean;
  /** Personal edition only: the page lives behind the personal-only settings guard. */
  personalOnly?: boolean;
  icon: React.ComponentType<{ className?: string }>;
  linkOptions: LinkOptions;
  title: string;
  setup?: boolean;
  /**
   * Which of the three groups of the person's own pages this entry sits in (BETA-UX-2: fourteen
   * entries in one list read as noise). Entries keep the order they are written in, inside a group.
   */
  group?: SettingsGroup;
};

/** The person's own pages, in the order the groups are drawn. The label is an i18n key. */
export const SETTINGS_GROUPS = [
  { id: "you", label: "You" },
  { id: "ai", label: "AI and agents" },
  { id: "tools", label: "Computer and keys" },
] as const;
export type SettingsGroup = (typeof SETTINGS_GROUPS)[number]["id"];

/** The group an entry is drawn in; the ones that name none sit with the person's own pages. */
export function groupOf(item: { group?: SettingsGroup }): SettingsGroup {
  return item.group ?? "you";
}

export const SETTINGS_SIDEBAR_ITEMS: SettingsSidebarItem[] = [
  {
    title: "Profile and preferences",
    group: "you",
    icon: IconSettings,
    /* `/settings` prefixes every other route here, and would otherwise light up on all of them. */
    linkOptions: { to: "/settings/profile" },
  },
  {
    /* Where updates go for every Bot at once; how much each Bot sends is on that Bot's page. */
    title: "Notifications",
    group: "you",
    icon: IconBell,
    linkOptions: { to: "/settings/notifications" },
  },
  {
    /* The number a person brings for their own agent, beside the notifications it sends. */
    title: "Personal WhatsApp",
    group: "you",
    icon: IconBrandWhatsapp,
    linkOptions: { to: "/settings/whatsapp" },
  },
  {
    /* The AI accounts your agents use, in the order they take over from each other. */
    title: "My AI accounts",
    group: "ai",
    icon: IconSparkles,
    linkOptions: { to: "/settings/ai" },
  },
  {
    /* Who may reach this computer from a phone, and which phones already do. */
    title: "Access from a phone",
    group: "tools",
    icon: IconDevices,
    linkOptions: { to: "/settings/phone" },
  },
  {
    /* Bring agents, skills, routines and memories from another app. */
    title: "Import",
    group: "ai",
    icon: IconFileImport,
    linkOptions: { to: "/settings/import" },
  },
  {
    /* What your agents spent this month, and the plan allowance of your accounts. */
    title: "My usage",
    group: "ai",
    icon: IconCoin,
    linkOptions: { to: "/settings/usage" },
  },
  {
    /* Whether Bots ask first, and rules for every Bot. Team settings are an administrator's. */
    title: "My approvals",
    group: "ai",
    icon: IconChecks,
    linkOptions: { to: "/settings/approvals" },
  },
  {
    /* The browsers signed in to the Recorder extension as you; each can be disconnected here. */
    title: "Browsers",
    group: "ai",
    icon: IconBrowser,
    linkOptions: { to: "/settings/browsers" },
  },
  {
    /* Who else's Bots use the Skills learned from your recordings: none, all, or the ones you open. */
    title: "What I learned from you",
    group: "ai",
    icon: IconSchool,
    linkOptions: { to: "/settings/learning" },
  },
  {
    /* What the deployment has and still needs: onboarding's checklist, to come back to. */
    title: "Getting started",
    group: "you",
    icon: IconListCheck,
    linkOptions: { to: "/settings/setup" },
    setup: true,
  },
  {
    /* Logins saved from a Bot's private sign-in form. */
    title: "Passwords and logins",
    group: "tools",
    icon: IconKey,
    linkOptions: { to: "/settings/passwords" },
  },
  {
    /*
     * Where Turno runs (here, or at a server) and what it runs here, with Restart and Stop.
     * "This computer" — not "Computer" — so it is not mistaken for the folders and browser page
     * below (#550; Iris 358, DE-PARA §3b).
     */
    title: "This computer",
    group: "tools",
    icon: IconDeviceDesktop,
    desktopOnly: true,
    linkOptions: { to: "/settings/this-computer" },
  },
  {
    /*
     * The folders the agents may read and the browsers they use. Right after "This computer" and
     * before every other tool, so the two computer pages read as one pair (#550; Iris 358,
     * DE-PARA §3b). Personal edition only — the page lives behind its guard.
     */
    title: "Folders and browser",
    group: "tools",
    icon: IconFolder,
    personalOnly: true,
    linkOptions: { to: "/settings/computer" },
  },
  {
    /* The version, whether a newer one is out, and Update and restart / Restart in one place. */
    title: "About and updates",
    group: "you",
    icon: IconInfoCircle,
    linkOptions: { to: "/settings/about" },
  },
  {
    /* The same mark Admin gives UI Components. It is the same subject seen from the other side. */
    devOnly: true,
    title: "Components gallery",
    group: "tools",
    icon: IconLayoutGrid,
    linkOptions: { to: "/settings/components-gallery" },
  },
];

/**
 * What the personal edition keeps of Admin. There is no Admin there, and the one person still stores
 * keys, writes skills, resets the computer and reads the trail. Apps are not here:
 * adding one and connecting it are the same step, on Connections, which also links here for keys and
 * saved logins.
 */
const PERSONAL_SETTINGS_SIDEBAR_ITEMS: SettingsSidebarItem[] = [
  {
    title: "Keys",
    group: "tools",
    icon: IconLock,
    linkOptions: { to: "/settings/credentials" },
  },
  {
    title: "Skills",
    group: "ai",
    icon: IconBook,
    linkOptions: { to: "/settings/skills" },
  },
  {
    title: managePaths("personal").auditLabel,
    group: "tools",
    icon: IconHistory,
    linkOptions: { to: "/settings/activity" },
  },
];

/**
 * The company's pages, for an administrator, under the Company group of Settings. They are the pages
 * Admin held, under the names the Settings map gave them: where a personal page and a company page
 * shared a name (AI and Providers, Usage and Usage and costs, Approvals and Approvals) the name now
 * says whose it is. The addresses stay `/admin/...`, so every link and bookmark keeps working.
 */
export const COMPANY_GROUPS: {
  label: string;
  items: Omit<SettingsSidebarItem, "setup">[];
}[] = [
  {
    label: "Access",
    items: [
      {
        title: "People",
        icon: IconUsers,
        linkOptions: { to: "/admin/people" },
      },
      {
        title: "Waitlist and guests",
        icon: IconUserPlus,
        linkOptions: { to: "/admin/waitlist" },
      },
      {
        title: "Permissions",
        icon: IconLockAccess,
        linkOptions: { to: "/admin/permissions" },
      },
      {
        title: "Single sign-on",
        icon: IconBuildingBank,
        linkOptions: { to: "/admin/identity-providers" },
      },
    ],
  },
  {
    label: "Company AI",
    items: [
      {
        title: "Company AI accounts",
        icon: IconBrain,
        linkOptions: { to: "/admin/providers" },
      },
      {
        title: "Client channels",
        icon: IconMessages,
        linkOptions: { to: "/admin/client-channels" },
      },
      {
        title: "Plugins",
        icon: IconPuzzle,
        linkOptions: { to: "/admin/plugins" },
      },
      {
        title: "Company skills",
        icon: IconSlash,
        linkOptions: { to: "/admin/skills" },
      },
      {
        title: "Automatic learning",
        icon: IconBulb,
        linkOptions: { to: "/admin/learning" },
      },
      {
        title: "Check-ins",
        icon: IconRadar,
        linkOptions: { to: "/admin/proactive" },
      },
    ],
  },
  {
    label: "Security",
    items: [
      {
        title: "Approval rules",
        icon: IconChecks,
        linkOptions: { to: "/admin/approvals" },
      },
      {
        title: "Limits",
        icon: IconShieldCheck,
        linkOptions: { to: "/admin/boundaries" },
      },
      {
        title: "Credentials",
        icon: IconKey,
        linkOptions: { to: "/admin/credentials" },
      },
      {
        title: "Computers",
        icon: IconDeviceDesktop,
        linkOptions: { to: "/admin/computers" },
      },
    ],
  },
  {
    label: "Record",
    items: [
      {
        title: managePaths("team").auditLabel,
        icon: IconListDetails,
        linkOptions: { to: "/admin/audit" },
      },
      {
        title: "Company usage and costs",
        icon: IconCoin,
        linkOptions: { to: "/admin/usage" },
      },
      {
        title: "What would happen",
        icon: IconZoomQuestion,
        linkOptions: { to: "/admin/what-if" },
      },
    ],
  },
  {
    label: "Advanced",
    items: [
      {
        title: "UI components",
        icon: IconLayoutGrid,
        linkOptions: { to: "/admin/components" },
      },
      {
        title: "Playground",
        icon: IconCode,
        linkOptions: { to: "/admin/playground" },
      },
    ],
  },
];

/** Where the company's pages open from, and the one entry Solo keeps of them: the audit trail. */
export const COMPANY_OVERVIEW: Omit<SettingsSidebarItem, "setup"> = {
  title: "Company overview",
  icon: IconSettings,
  exact: true,
  linkOptions: { to: "/admin" },
};
const SOLO_AUDIT: Omit<SettingsSidebarItem, "setup"> = {
  title: managePaths("team").auditLabel,
  group: "tools",
  icon: IconListDetails,
  linkOptions: { to: "/admin/audit" },
};

/**
 * The menu's own icon for the page at `pathname`: the entry whose address is the longest prefix of
 * it, or null. A page draws it beside its title, so the title and the menu entry are one mark.
 */
export function settingsIconFor(
  pathname: string,
): React.ComponentType<{ className?: string }> | null {
  const all = [
    ...SETTINGS_SIDEBAR_ITEMS,
    ...PERSONAL_SETTINGS_SIDEBAR_ITEMS,
    ...COMPANY_GROUPS.flatMap((group) => group.items),
    COMPANY_OVERVIEW,
    SOLO_AUDIT,
  ];
  let best: {
    to: string;
    icon: React.ComponentType<{ className?: string }>;
  } | null = null;
  for (const item of all) {
    const to = String((item.linkOptions as { to?: string }).to ?? "");
    const hit =
      to === "/settings" || to === "/admin"
        ? pathname === to
        : pathname === to || pathname.startsWith(`${to}/`);
    if (hit && (!best || to.length > best.to.length))
      best = { to, icon: item.icon };
  }
  return best?.icon ?? null;
}

/** Rows that only exist where Intelligence runs Learning, recordings and learned skills. */
const NEEDS_INTELLIGENCE = new Set([
  "What I learned from you",
  "Browsers",
  "Automatic learning",
]);

export function settingsSidebarItems(
  edition: "team" | "personal",
  intelligence = true,
  hermes = false,
): SettingsSidebarItem[] {
  // Passwords is called Saved logins there, as on Connections.
  const items =
    edition === "personal"
      ? [
          ...SETTINGS_SIDEBAR_ITEMS.map((item) =>
            item.title === "Passwords and logins"
              ? { ...item, title: "Saved logins" }
              : item,
          ),
          ...PERSONAL_SETTINGS_SIDEBAR_ITEMS,
        ]
      : SETTINGS_SIDEBAR_ITEMS.filter((item) => !item.personalOnly);
  // Hermes learning puts "What I learned from you" back without Intelligence; the rest stay out.
  return intelligence
    ? items
    : items.filter(
        (item) =>
          !NEEDS_INTELLIGENCE.has(item.title) ||
          (hermes && item.title === "What I learned from you"),
      );
}

/**
 * What the Settings menu lists and counts, for every place that draws it: the old inset sidebar and
 * the menu column inside the app frame (Design System v1.1, Shell · Configurações).
 */
export function useSettingsNav() {
  const user = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const canSetUp = mayOpenSetup(user, capabilities);
  /*
   * What an admin can act on, counted beside Setup: rows that need setup and say how. Onboarding
   * leaves the checklist out, so this is where an admin learns something is waiting on them. Never
   * asked for anybody else, who could not fix any of it.
   */
  const checklist = useQuery({
    ...setupChecklistQueryOptions(),
    enabled: canSetUp,
  }).data;
  const solo = useIsSolo();
  /*
   * Solo sees the first day, not the server's rows, so only what blocks the first task is counted:
   * the model row. Computer and more apps are optional and never badge a person on their own machine.
   */
  const toFix =
    checklist?.audience === "admin"
      ? checklist.rows.filter(
          (row) =>
            row.status === "needs_setup" &&
            row.fix !== null &&
            (!solo || row.id === "model"),
        ).length
      : 0;
  const intelligence = offersIntelligence(capabilities);
  const hermes = offersHermesLearning(capabilities);
  // Suggestions waiting for the person, counted beside "What I learned from you" under Hermes.
  const learnedPending = usePendingLearnedCount(hermes);
  const items = settingsSidebarItems(
    capabilities?.edition ?? "team",
    intelligence,
    hermes,
  );
  const development = import.meta.env?.DEV === true;
  /*
   * The company's pages belong to an administrator of a team that uses the workspace as a company.
   * Solo hides them, but the audit trail stays, among the person's own pages. The personal edition
   * has no Admin at all and is handled by its own list above.
   */
  const team = (capabilities?.edition ?? "team") === "team";
  const administrator = user?.role === "admin";
  const company =
    team && administrator && workspaceModeOf(capabilities) === "company";
  const soloAudit = team && administrator && !company;
  const personalItems = soloAudit
    ? [...items, SOLO_AUDIT as SettingsSidebarItem]
    : items;
  const groups = SETTINGS_GROUPS.map((group) => ({
    ...group,
    items: personalItems.filter(
      (option) =>
        groupOf(option) === group.id &&
        (!option.setup || canSetUp) &&
        (!option.desktopOnly || desktopShell() !== null) &&
        (!option.devOnly || development),
    ),
  })).filter((group) => group.items.length > 0);
  const offered = (option: Omit<SettingsSidebarItem, "setup">) =>
    intelligence ||
    !NEEDS_INTELLIGENCE.has(option.title) ||
    (hermes && option.title === "What I learned from you");
  return {
    company,
    groups,
    learnedPending,
    offered,
    solo,
    toFix,
  };
}

export function SettingsSidebar({
  ...props
}: React.ComponentProps<typeof Sidebar>) {
  const { t } = useTranslation();
  const { company, groups, learnedPending, offered, solo, toFix } =
    useSettingsNav();
  return (
    /*
     * THE COLUMN IS NAVIGATION, AND SAYS SO (#120). Every other shell in the app reaches its menu
     * through a landmark — the app sidebar and the skin's rails are `<nav>`s — and this one was the
     * exception: an axe run on Settings › My approvals at 1440 found 17 menu items outside `nav`,
     * `aside` and `main`, so somebody moving by landmarks could not reach the Settings menu at all.
     * The `<nav>` sits INSIDE the sidebar, around its header and menus, not around the sidebar:
     * SidebarInset finds the sidebar as its `peer` sibling to draw the inset margin, border and
     * rounded corners, and a wrapper there cut that link and flattened every Settings page.
     * `contents` keeps the sidebar's own flex column.
     */
    <Sidebar variant="inset" {...props}>
      <nav aria-label={t("Settings")} className="contents">
        {/* Matched to the app sidebar's header, as Admin's is. Admin and Settings share this sidebar. */}
        <SidebarHeader className="h-12 p-2">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                render={(props) => (
                  <Link {...appLinkOptions} {...props}>
                    <IconArrowLeft className="mr-2 h-4 w-4" />
                    {t("Back to app")}
                  </Link>
                )}
              />
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          {/*
           * Group outside menu, as Admin has it. The other way round nests a list item inside a div
           * inside the `ul`, which is not markup a list is allowed to be made of. The person's own
           * pages come in three labelled groups (BETA-UX-2); a group with nothing in it is not drawn.
           */}
          {groups.map((group) => (
            <SidebarGroup key={group.id}>
              <SidebarGroupLabel>{t(group.label)}</SidebarGroupLabel>
              <SidebarMenu className="gap-px">
                {group.items.map((option) => (
                  <SidebarMenuItem key={option.title}>
                    <SidebarMenuButton
                      render={(props) => (
                        <Link
                          {...option.linkOptions}
                          activeOptions={{ exact: option.exact ?? false }}
                          activeProps={{ className: "bg-foreground/5" }}
                          {...props}
                        >
                          <option.icon className="mr-2 h-4 w-4" />
                          {t(
                            option.setup && solo
                              ? "Your first day"
                              : option.title,
                          )}
                          {option.linkOptions.to === "/settings/about" ? (
                            <UpdateDot className="ml-auto bg-primary" />
                          ) : null}
                          {option.setup && toFix > 0 ? (
                            <span className="sr-only">
                              {toFix === 1
                                ? t(", {{count}} needs setup", { count: toFix })
                                : t(", {{count}} need setup", { count: toFix })}
                            </span>
                          ) : null}
                        </Link>
                      )}
                    />
                    {option.setup && toFix > 0 ? (
                      <SidebarMenuBadge aria-hidden="true">
                        {toFix}
                      </SidebarMenuBadge>
                    ) : null}
                    {option.title === "What I learned from you" &&
                    learnedPending > 0 ? (
                      <SidebarMenuBadge aria-hidden="true">
                        {learnedPending}
                      </SidebarMenuBadge>
                    ) : null}
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroup>
          ))}
          {company ? (
            <>
              <SidebarGroup>
                <SidebarGroupLabel>
                  {t("Company", { context: "menu" })}
                </SidebarGroupLabel>
                <SidebarMenu className="gap-px">
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      render={(props) => (
                        <Link
                          {...COMPANY_OVERVIEW.linkOptions}
                          activeOptions={{ exact: true }}
                          activeProps={{ className: "bg-foreground/5" }}
                          {...props}
                        >
                          <COMPANY_OVERVIEW.icon className="mr-2 h-4 w-4" />
                          {t(COMPANY_OVERVIEW.title)}
                        </Link>
                      )}
                    />
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroup>
              {COMPANY_GROUPS.map((group) => (
                <SidebarGroup key={group.label}>
                  <SidebarGroupLabel>{t(group.label)}</SidebarGroupLabel>
                  <SidebarMenu className="gap-px">
                    {group.items.filter(offered).map((option) => (
                      <SidebarMenuItem key={option.title}>
                        <SidebarMenuButton
                          render={(props) => (
                            <Link
                              {...option.linkOptions}
                              activeProps={{ className: "bg-foreground/5" }}
                              {...props}
                            >
                              <option.icon className="mr-2 h-4 w-4" />
                              {t(option.title)}
                            </Link>
                          )}
                        />
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </SidebarGroup>
              ))}
            </>
          ) : null}
        </SidebarContent>
        <SidebarRail />
      </nav>
    </Sidebar>
  );
}

/** One row of the flat Settings menu: the page itself, plus the setup count on Company Overview. */
export type SettingsPageNav = SettingsPageDef & {
  setup?: boolean;
};

export type SettingsPageNavGroup = SettingsGroupDef & {
  items: SettingsPageNav[];
};

/**
 * THE FLAT SETTINGS MENU (#845, CEO 14/12): 5 groups, 21 items, zero tabs and zero scope switch.
 *
 * The old `useSettingsNav` stays for the inset SettingsSidebar and the tests that still exercise
 * it; the Settings frame and mobile menu draw this one.
 */
export function useSettingsPagesNav(): {
  groups: SettingsPageNavGroup[];
  company: boolean;
  admin: boolean;
  totalCompany: boolean;
  toFix: number;
  solo: boolean;
  edition: "team" | "personal";
  desktop: boolean;
  development: boolean;
} {
  const user = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const development = import.meta.env?.DEV === true;
  const canSetUp = mayOpenSetup(user, capabilities);
  const checklist = useQuery({
    ...setupChecklistQueryOptions(),
    enabled: canSetUp,
  }).data;
  const solo = useIsSolo();
  const toFix =
    checklist?.audience === "admin"
      ? checklist.rows.filter(
          (row) =>
            row.status === "needs_setup" &&
            row.fix !== null &&
            (!solo || row.id === "model"),
        ).length
      : 0;
  const edition = capabilities?.edition ?? "team";
  const team = edition === "team";
  const admin = user?.role === "admin";
  const company = team && admin && workspaceModeOf(capabilities) === "company";
  const desktop = desktopShell() !== null;
  const visible = visibleSettingsPages({
    edition,
    admin,
    totalCompany: company,
  });
  const withSetup = visible.map((page) =>
    page.id === "company" && canSetUp ? { ...page, setup: true } : page,
  );
  const groups: SettingsPageNavGroup[] = FLAT_SETTINGS_GROUPS.map((group) => ({
    ...group,
    items: withSetup.filter((page) => page.group === group.id),
  })).filter((group) => group.items.length > 0);
  return {
    groups,
    company,
    admin,
    totalCompany: company,
    toFix,
    solo,
    edition,
    desktop,
    development,
  };
}
