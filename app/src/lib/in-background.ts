// Ported from CopilotKit/OpenBot, #3063 / commit e17e9b4713337b5f9d37072fa19f1f958ab1d771 (MIT).
import type { QueryClient } from "@tanstack/react-query";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ChannelPage, ChannelSummary } from "@/lib/channels/queries";
import type { CredentialStatus } from "@/lib/credentials/queries";
import type { PeoplePage, Person } from "@/lib/people/queries";
import type { SkillInput } from "@/lib/plugins/mutations";
import type { PluginSkill, PluginsPage } from "@/lib/plugins/queries";
import type { ProjectDetail, ProjectSummary } from "@/lib/projects/queries";
import type { RoutineRecord, RoutinesPage } from "@/lib/routines/queries";
import type { TeamBot, TeamBotsData } from "@/lib/team-bots";

/**
 * The two cache writes the helpers below need, as TanStack Query's own `QueryClient` answers them,
 * so a production client and a test client are the same shape.
 */
export type CacheQueryClient = Pick<
  QueryClient,
  "setQueryData" | "setQueriesData"
>;

export type InfinitePages<TPage> = {
  pages: TPage[];
  pageParams: unknown[];
};

/**
 * Read again, behind the screen, what a write changed, without making the write wait for it.
 *
 * TanStack Query waits for a promise a mutation's `onSuccess` or `onSettled` returns before the
 * mutation is done ("awaited Promises", https://tkdodo.eu/blog/mastering-mutations-in-react-query;
 * https://tanstack.com/query/v5/docs/framework/react/guides/invalidations-from-mutations). A factory
 * that returned `invalidateQueries` from them held every press until every list under that key had
 * been read again: the server's answer, then a second round trip, before a sheet could close, a page
 * could open or a button could stop saying "Saving…". Creating a Bot waited on the whole roster,
 * page by page.
 *
 * A write whose answer says what changed puts that answer in the cache first (`setQueryData`), so the
 * next screen draws it at once, and passes the refetch here. The refetch still runs, at once, and
 * corrects anything the answer did not say. A write that answers nothing a screen can draw, and whose
 * screen shows the pressed value only while the write is pending (TanStack's "via the UI" optimistic
 * update), keeps returning its refetch, so that value is not taken back before the new one arrives.
 *
 * `invalidateQueries` resolves rather than rejects when a refetch fails (its `throwOnError` is off),
 * and the query that failed shows its own error, so nothing is lost by not waiting.
 */
export function inBackground(...refreshes: Promise<unknown>[]): void {
  for (const refresh of refreshes) void refresh;
}

/**
 * One Bot as the server just answered it, put where its page and every list of Bots read it, so the
 * screen a write leads to draws it at once. The refetch that follows (`inBackground`) corrects
 * whatever else the server decided.
 */
export function putBotInCache(
  queryClient: CacheQueryClient,
  bot: AgentProfile,
): void {
  queryClient.setQueryData(["agents", "detail", bot.id], bot);
  queryClient.setQueriesData<AgentProfile[]>(
    { queryKey: ["agents", "list"] },
    (list) => list?.map((each) => (each.id === bot.id ? bot : each)),
  );
}

/** A Bot that did not exist a moment ago, on the person's own list too. */
export function putNewBotInCache(
  queryClient: CacheQueryClient,
  bot: AgentProfile,
): void {
  putBotInCache(queryClient, bot);
  queryClient.setQueryData<AgentProfile[]>(
    ["agents", "list", { hidden: Boolean(bot.hidden) }],
    (list) =>
      list && !list.some((each) => each.id === bot.id) ? [...list, bot] : list,
  );
}

/** One Bot changed in place: `change` applied to it wherever it is read. */
export function patchBotInCache(
  queryClient: CacheQueryClient,
  agentId: string,
  change: Partial<AgentProfile>,
): void {
  queryClient.setQueryData<AgentProfile>(
    ["agents", "detail", agentId],
    (bot) => (bot ? { ...bot, ...change } : bot),
  );
  queryClient.setQueriesData<AgentProfile[]>(
    { queryKey: ["agents", "list"] },
    (list) =>
      list?.map((each) =>
        each.id === agentId ? { ...each, ...change } : each,
      ),
  );
}

/** One Bot taken off the person's list of the given kind (hidden or not). */
export function dropBotFromListCache(
  queryClient: CacheQueryClient,
  agentId: string,
  hidden: boolean,
): void {
  queryClient.setQueryData<AgentProfile[]>(
    ["agents", "list", { hidden }],
    (list) => list?.filter((each) => each.id !== agentId),
  );
}

/** Remove a deleted Bot from all agent list queries at once. */
export function removeBotFromListsCache(
  queryClient: CacheQueryClient,
  agentId: string,
): void {
  queryClient.setQueriesData<AgentProfile[]>(
    { queryKey: ["agents", "list"] },
    (list) => list?.filter((each) => each.id !== agentId),
  );
}

/** Every place a conversation's row is listed: the roster, its searches and the Bots panel's lists. */
export const CHANNEL_ROW_LISTS = [
  ["channels", "list"],
  ["channels", "search"],
  ["channels", "by-bot"],
] as const;

/**
 * One conversation's row changed (or, with `null`, taken away) in every list that holds it, so the
 * screen a write leaves on shows it at once. The refetch that follows (`inBackground`) corrects
 * whatever else the server decided.
 */
export function patchChannelRowsInCache(
  queryClient: CacheQueryClient,
  channelId: string,
  change: Partial<ChannelSummary> | null,
): void {
  const patch = (data: InfinitePages<ChannelPage> | undefined) =>
    data && {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        channels:
          change === null
            ? page.channels.filter((row) => row.id !== channelId)
            : page.channels.map((row) =>
                row.id === channelId ? { ...row, ...change } : row,
              ),
      })),
    };
  for (const queryKey of CHANNEL_ROW_LISTS) {
    queryClient.setQueriesData<InfinitePages<ChannelPage>>({ queryKey }, patch);
  }
}

/**
 * One credential as the server just answered it, on the vault's list (oldest first, so a new one
 * last), so the list a save or a revoke leads to draws it at once.
 */
export function putCredentialInCache(
  queryClient: CacheQueryClient,
  credential: CredentialStatus,
): void {
  queryClient.setQueryData<CredentialStatus[]>(
    ["credentials", "list"],
    (list) =>
      !list
        ? list
        : list.some((each) => each.id === credential.id)
          ? list.map((each) => (each.id === credential.id ? credential : each))
          : [...list, credential],
  );
}

/**
 * The list of routines with one routine as the server just answered it, or without it (`null` for
 * the id's), so the screen a change or a delete leads to draws it at once.
 */
export function putRoutineInCache(
  queryClient: CacheQueryClient,
  id: string,
  routine: RoutineRecord | null,
): void {
  queryClient.setQueryData<RoutinesPage>(
    ["routines", "list"],
    (page) =>
      page && {
        ...page,
        routines:
          routine === null
            ? page.routines.filter((each) => each.id !== id)
            : page.routines.some((each) => each.id === id)
              ? page.routines.map((each) => (each.id === id ? routine : each))
              : [...page.routines, routine],
      },
  );
}

/** Update a routine's `enabled` state in place in the cached routines list. */
export function patchRoutineEnabledInCache(
  queryClient: CacheQueryClient,
  id: string,
  enabled: boolean,
): void {
  queryClient.setQueryData<RoutinesPage>(
    ["routines", "list"],
    (page) =>
      page && {
        ...page,
        routines: page.routines.map((each) =>
          each.id === id ? { ...each, enabled } : each,
        ),
      },
  );
}

/**
 * The list of skills on the plugins page with the server's updated list or with the saved skill
 * upserted in alphabetical order (by title and then slug), or without a deleted slug (`null`).
 */
export function putSkillInCache(
  queryClient: CacheQueryClient,
  slug: string,
  skillOrList: PluginSkill | PluginSkill[] | null,
): void {
  queryClient.setQueryData<PluginsPage>(["plugins", "page"], (page) => {
    if (!page) return page;
    if (Array.isArray(skillOrList)) {
      if (skillOrList.length === 0) return page;
      return { ...page, skills: skillOrList };
    }
    const others = page.skills.filter((each) => each.slug !== slug);
    const nextSkills = skillOrList
      ? [...others, skillOrList].sort(
          (a, b) =>
            a.title.localeCompare(b.title) || a.slug.localeCompare(b.slug),
        )
      : others;
    return { ...page, skills: nextSkills };
  });
}

/** Build a `PluginSkill` record from a `SkillInput` when a server response omits the full list. */
export function skillFromInput(
  input: SkillInput,
  existing?: PluginSkill,
): PluginSkill {
  return {
    id: existing?.id ?? input.slug,
    slug: input.slug,
    ownerUserId: existing?.ownerUserId ?? null,
    ...(existing?.ownerName !== undefined
      ? { ownerName: existing.ownerName }
      : {}),
    title: input.title.trim(),
    summary: input.summary ?? existing?.summary ?? "",
    instructions: input.instructions.trim(),
    readable: existing?.readable ?? true,
    origin: existing?.origin ?? "yours",
    installedBy: existing?.installedBy ?? null,
    ...(existing?.category !== undefined
      ? { category: existing.category }
      : {}),
    ...(existing?.license !== undefined ? { license: existing.license } : {}),
    ...(existing?.sourceUrl !== undefined
      ? { sourceUrl: existing.sourceUrl }
      : {}),
    grantedTo: existing?.grantedTo ?? [],
    tools: input.tools ?? existing?.tools ?? [],
  };
}

/** Update `team-bots` cache when a Team Bot is published, unpublished, or assigned to a group. */
export function putTeamBotPublicationInCache(
  queryClient: CacheQueryClient,
  input: {
    botId: string;
    audience: "team" | "people";
    emails: string[];
    groups: string[];
  },
): void {
  queryClient.setQueryData<TeamBotsData>(["team-bots"], (data) => {
    if (!data) return data;
    const existing = data.teamBots.find((bot) => bot.id === input.botId);
    const publishable = data.publishable.find((bot) => bot.id === input.botId);
    const nextBot: TeamBot = existing
      ? {
          ...existing,
          audience: input.audience,
          people: input.emails,
          groups: input.groups,
        }
      : {
          id: input.botId,
          name: publishable?.name ?? input.botId,
          title: publishable?.title ?? "",
          roleDescription: "",
          mine: true,
          audience: input.audience,
          publishedAt: new Date().toISOString(),
          assigned: false,
          visibleToTeam: true,
          people: input.emails,
          groups: input.groups,
          assignments: [],
        };
    return {
      teamBots: existing
        ? data.teamBots.map((bot) => (bot.id === input.botId ? nextBot : bot))
        : [...data.teamBots, nextBot],
      publishable: data.publishable.filter((bot) => bot.id !== input.botId),
    };
  });
}

export function removeTeamBotPublicationFromCache(
  queryClient: CacheQueryClient,
  botId: string,
): void {
  queryClient.setQueryData<TeamBotsData>(["team-bots"], (data) => {
    if (!data) return data;
    const removed = data.teamBots.find((bot) => bot.id === botId);
    return {
      teamBots: data.teamBots.filter((bot) => bot.id !== botId),
      publishable:
        removed && !data.publishable.some((bot) => bot.id === botId)
          ? [
              ...data.publishable,
              { id: removed.id, name: removed.name, title: removed.title },
            ]
          : data.publishable,
    };
  });
}

export function patchTeamBotAssignmentInCache(
  queryClient: CacheQueryClient,
  input: { botId: string; group: string; remove?: boolean },
): void {
  queryClient.setQueryData<TeamBotsData>(["team-bots"], (data) => {
    if (!data) return data;
    return {
      ...data,
      teamBots: data.teamBots.map((bot) => {
        if (bot.id !== input.botId) return bot;
        const current = bot.assignments ?? [];
        const assignments = input.remove
          ? current.filter((group) => group !== input.group)
          : current.includes(input.group)
            ? current
            : [...current, input.group];
        return { ...bot, assignments };
      }),
    };
  });
}

/** Update a person in place across all cached pages of `peopleKeys.all`. */
export function putPersonInCache(
  queryClient: CacheQueryClient,
  person: Person,
): void {
  queryClient.setQueriesData<InfinitePages<PeoplePage>>(
    { queryKey: ["people", "list"] },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          people: page.people.map((each) =>
            each.id === person.id ? person : each,
          ),
        })),
      },
  );
}

/** Add a newly created person to the default people list page if present. */
export function putNewPersonInCache(
  queryClient: CacheQueryClient,
  person: Person,
): void {
  putPersonInCache(queryClient, person);
  queryClient.setQueryData<InfinitePages<PeoplePage>>(
    ["people", "list", { search: "" }],
    (data) => {
      if (!data || data.pages.length === 0) return data;
      const firstPage = data.pages[0];
      if (
        !firstPage ||
        firstPage.people.some((each) => each.id === person.id)
      ) {
        return data;
      }
      return {
        ...data,
        pages: [
          { ...firstPage, people: [...firstPage.people, person] },
          ...data.pages.slice(1),
        ],
      };
    },
  );
}

/** Put a project's detail into cache and update/remove its entry in the project list cache. */
export function putProjectInCache(
  queryClient: CacheQueryClient,
  project: ProjectDetail,
): void {
  queryClient.setQueryData(["projects", "detail", project.id], project);
  queryClient.setQueryData<ProjectSummary[]>(["projects", "list"], (list) =>
    !list
      ? list
      : list.some((each) => each.id === project.id)
        ? list.map((each) =>
            each.id === project.id ? { ...each, ...project } : each,
          )
        : [...list, project],
  );
}

export function removeProjectFromCache(
  queryClient: CacheQueryClient,
  projectId: string,
): void {
  queryClient.setQueryData<ProjectSummary[]>(["projects", "list"], (list) =>
    !list ? list : list.filter((each) => each.id !== projectId),
  );
}

/**
 * Where a routine's switch was just pressed, from the press until the write and read settle.
 * A refusal ends the write (`isPending === false`), so the switch goes back to `routine.enabled`.
 */
export function shownRoutineEnabled(
  routine: Pick<RoutineRecord, "id" | "enabled">,
  mutation: {
    isPending: boolean;
    variables?: { id: string; enabled: boolean };
  },
): boolean {
  return mutation.isPending && mutation.variables?.id === routine.id
    ? mutation.variables.enabled
    : routine.enabled;
}

/**
 * The role just picked for a person/member, from the moment it is picked until the read that
 * carries it lands. A refusal ends the write and puts the role back.
 */
export function shownPersonRole<TRole extends string>(
  person: { id: string; role: TRole },
  mutation: {
    isPending: boolean;
    variables?: { userId?: string; memberId?: string; role: TRole };
  },
): TRole {
  const targetId = mutation.variables?.memberId ?? mutation.variables?.userId;
  return mutation.isPending && targetId === person.id && mutation.variables
    ? mutation.variables.role
    : person.role;
}
