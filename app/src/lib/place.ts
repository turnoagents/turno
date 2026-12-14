import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import i18n from "@/i18n";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { channelQueryOptions } from "@/lib/channels/queries";
import { appConfig } from "@/lib/generated/application-config";
import { projectDetailQueryOptions } from "@/lib/projects/queries";

/** Which part of the sidebar a page belongs to, so the right row is lit. */
export type Section =
  | "chat"
  | "routines"
  | "bots"
  | "projects"
  | "skills"
  | "knowledge"
  | "connections"
  | "other";

/**
 * What the frame needs to know about the page inside it: its name for the breadcrumbs, and the one
 * Bot it is about when it is about exactly one. Read from the URL and the caches the page itself
 * fills, so the frame never asks the server anything the page did not.
 */
export type Place = {
  section: Section;
  /**
   * The breadcrumb before the page's name: the section the page sits in (Agents, Projects,
   * Routines, ...). Undefined when the page is the section itself, so the trail is just its name.
   */
  crumb?: string;
  /** The page's name, the last breadcrumb. */
  label: string;
  /** A sub-page under the label, such as a Bot page's tab. */
  detail?: string;
  /** The single Bot this page is about, or undefined. */
  botId?: string;
  channelId?: string;
  /**
   * The page draws OpenBot's own Computer pane, opened by `?watch`. The frame's computer toggle
   * drives that pane rather than opening a second one beside it.
   */
  ownsWatch: boolean;
  watching: boolean;
  /** OpenBot's new-conversation page with its Bot already chosen: the coworker home. */
  coworkerHome: boolean;
};

type Parsed = Omit<Place, "label" | "botId" | "watching" | "coworkerHome"> & {
  label: string | ((name: string | undefined) => string);
  /** The project a `/projects/:id` page is about. */
  projectFromUrl?: string;
  agentFromUrl?: string;
};

const BOT_TABS: Record<string, string> = {
  setup: "Setup",
  access: "Access",
  activity: "Activity",
  approvals: "Approvals",
  memory: "Memory sources",
  reach: "Reach",
  responsibilities: "Goals",
  routines: "Routines",
  sharing: "Sharing",
  knowledge: "Knowledge",
};

/**
 * The page a pathname is, as the app names its own views: a Bot's name for a chat with it,
 * "Activity" and "Memories" for its two workspace views, and OpenBot's own page names otherwise.
 */
export function parsePlace(
  pathname: string,
  search: { agent?: unknown },
): Parsed {
  const agent = typeof search.agent === "string" ? search.agent : undefined;
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") {
    return {
      section: "chat",
      crumb: agentsCrumb(),
      label: i18n.t("New chat"),
      ownsWatch: false,
    };
  }
  if (path === "/channel/new") {
    return {
      section: "chat",
      crumb: agentsCrumb(),
      label: (bot) => bot ?? i18n.t("New chat"),
      agentFromUrl: agent,
      ownsWatch: false,
    };
  }
  const channel = path.match(/^\/(channel|group)\/([^/]+)$/);
  if (channel) {
    return {
      section: "chat",
      crumb: agentsCrumb(),
      label: (bot) => bot ?? i18n.t("Conversation"),
      channelId: decodeURIComponent(channel[2]),
      ownsWatch: channel[1] === "channel",
    };
  }
  if (path === "/bot") {
    return {
      section: "chat",
      crumb: agentsCrumb(),
      label: (bot) => bot ?? i18n.t("Conversation"),
      agentFromUrl: agent,
      ownsWatch: true,
    };
  }
  // A ready-made agent's own page (#246) is not an agent called "ready": it sits under Agents, in
  // the tab of ready-made ones.
  if (/^\/bots\/ready\/[^/]+$/.test(path)) {
    return {
      section: "bots",
      crumb: agentsCrumb(),
      label: i18n.t("Ready-made agents"),
      ownsWatch: false,
    };
  }
  const bot = path.match(/^\/bots\/([^/]+)(?:\/([^/]+))?$/);
  if (bot) {
    return {
      section: "bots",
      crumb: agentsCrumb(),
      label: (name) => name ?? i18n.t("Agent"),
      detail: bot[2] ? i18n.t(BOT_TABS[bot[2]] ?? bot[2]) : undefined,
      agentFromUrl: decodeURIComponent(bot[1]),
      ownsWatch: false,
    };
  }
  if (path === "/tasks/board") {
    return { section: "other", label: i18n.t("Tasks"), ownsWatch: false };
  }
  if (path === "/business") {
    return { section: "other", label: i18n.t("Business"), ownsWatch: false };
  }
  if (path === "/bots" || path === "/agents") {
    return { section: "bots", label: i18n.t("Agents"), ownsWatch: false };
  }
  if (path === "/projects") {
    return { section: "projects", label: i18n.t("Projects"), ownsWatch: false };
  }
  const project = path.match(
    /^\/projects\/([^/]+)(?:\/(?:pages|boards)\/[^/]+)?$/,
  );
  if (project) {
    return {
      section: "projects",
      crumb: i18n.t("Projects"),
      label: (name) => name ?? i18n.t("Project"),
      projectFromUrl: decodeURIComponent(project[1]),
      ownsWatch: false,
    };
  }
  if (path === "/s/routines/new" || path === "/routines/new") {
    return {
      section: "routines",
      crumb: i18n.t("Routines"),
      label: i18n.t("New routine"),
      ownsWatch: false,
    };
  }
  if (path === "/s/routines" || path === "/routines") {
    return { section: "routines", label: i18n.t("Routines"), ownsWatch: false };
  }
  if (path === "/calendar") {
    return { section: "other", label: i18n.t("Calendar"), ownsWatch: false };
  }
  if (path === "/s/memories") {
    // Memory is Knowledge's first tab now; an old rail link still lands there.
    return {
      section: "knowledge",
      label: i18n.t("Memories"),
      ownsWatch: false,
    };
  }
  if (path.startsWith("/library")) {
    return { section: "other", label: i18n.t("Library"), ownsWatch: false };
  }
  if (path.startsWith("/knowledge")) {
    return {
      section: "knowledge",
      label: i18n.t("Knowledge"),
      ownsWatch: false,
    };
  }
  if (path.startsWith("/skills") || path.startsWith("/capabilities")) {
    return {
      section: "skills",
      label: i18n.t("Skills"),
      ownsWatch: false,
    };
  }
  if (path.startsWith("/connections")) {
    return {
      section: "connections",
      label: i18n.t("Connections"),
      ownsWatch: false,
    };
  }
  if (path === "/admin" || path.startsWith("/admin/")) {
    // One tab for Settings and Admin: the menu inside it holds both (#338).
    return { section: "other", label: i18n.t("Settings"), ownsWatch: false };
  }
  if (path === "/settings" || path.startsWith("/settings/")) {
    return { section: "other", label: i18n.t("Settings"), ownsWatch: false };
  }
  return {
    section: "other",
    label: appConfig.brand.productName,
    ownsWatch: false,
  };
}

/** The first crumb of a chat or a Bot's page: the Bots section, said as the sidebar says it. */
function agentsCrumb(): string {
  return i18n.t("Agents");
}

export function botName(
  agents: AgentProfile[] | undefined,
  id: string | undefined,
): string | undefined {
  if (!id) return undefined;
  return agents?.find((agent) => agent.id === id)?.name;
}

export function usePlace(): Place {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const agent = useRouterState({
    select: (state) => (state.location.search as { agent?: unknown }).agent,
  });
  // The conversation's panel is open for `?panel=` or either flag older links carry.
  const watch = useRouterState({
    select: (state) => {
      const search = state.location.search as {
        watch?: unknown;
        settings?: unknown;
        panel?: unknown;
      };
      return (
        search.watch === true ||
        search.settings === true ||
        search.panel !== undefined
      );
    },
  });
  const parsed = parsePlace(pathname, { agent });
  const project = useQuery({
    ...projectDetailQueryOptions(parsed.projectFromUrl ?? ""),
    enabled: parsed.projectFromUrl !== undefined,
  });
  const agents = useQuery(agentListQueryOptions());
  // The page reads the same key, so this is the page's own fetch rather than a second one.
  const channel = useQuery({
    ...channelQueryOptions(parsed.channelId ?? ""),
    enabled: parsed.channelId !== undefined,
  });
  const channelBots = parsed.channelId ? channel.data?.agentIds : undefined;
  const botId =
    parsed.agentFromUrl ??
    (channelBots?.length === 1 ? channelBots[0] : undefined);
  const name =
    botName(agents.data, botId) ??
    (parsed.channelId ? channel.data?.name : undefined) ??
    (parsed.projectFromUrl ? project.data?.name : undefined);
  return {
    section: parsed.section,
    crumb: parsed.crumb,
    label: typeof parsed.label === "string" ? parsed.label : parsed.label(name),
    detail: parsed.detail,
    botId,
    coworkerHome: pathname.replace(/\/+$/, "") === "/channel/new" && !!botId,
    channelId: parsed.channelId,
    ownsWatch: parsed.ownsWatch,
    watching: parsed.ownsWatch && watch,
  };
}
