// Adapted from CopilotKit/OpenBot, #3063 / commit e17e9b4713337b5f9d37072fa19f1f958ab1d771 (MIT).
import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { AgentProfile } from "../src/lib/agents/queries";
import type { ChannelPage } from "../src/lib/channels/queries";
import type { CredentialStatus } from "../src/lib/credentials/queries";
import {
  dropBotFromListCache,
  type InfinitePages,
  inBackground,
  patchBotInCache,
  patchChannelRowsInCache,
  patchRoutineEnabledInCache,
  patchTeamBotAssignmentInCache,
  putBotInCache,
  putCredentialInCache,
  putNewBotInCache,
  putNewPersonInCache,
  putPersonInCache,
  putProjectInCache,
  putRoutineInCache,
  putSkillInCache,
  putTeamBotPublicationInCache,
  removeBotFromListsCache,
  removeProjectFromCache,
  removeTeamBotPublicationFromCache,
  shownPersonRole,
  shownRoutineEnabled,
  skillFromInput,
} from "../src/lib/in-background";
import type { PeoplePage, Person } from "../src/lib/people/queries";
import type { PluginSkill, PluginsPage } from "../src/lib/plugins/queries";
import type {
  ProjectDetail,
  ProjectSummary,
} from "../src/lib/projects/queries";
import type { RoutineRecord, RoutinesPage } from "../src/lib/routines/queries";
import type { TeamBotsData } from "../src/lib/team-bots";

function makeBot(
  id: string,
  name: string,
  overrides: Partial<AgentProfile> = {},
): AgentProfile {
  return {
    id,
    name,
    title: "Powered by Turno",
    roleDescription: `You are ${name}.`,
    avatarSeed: name,
    visibility: "private",
    endpoint: null,
    builtIn: true,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    ...overrides,
  };
}

describe("Immediate write answers and background refetches (#768 / #3063)", () => {
  test("inBackground starts every refetch immediately and returns void without waiting for slow list reads", async () => {
    let settled = false;
    let release!: () => void;
    const slowRefetch = new Promise<void>((resolve) => {
      release = () => {
        settled = true;
        resolve();
      };
    });

    const returned = inBackground(slowRefetch);
    expect(returned).toBeUndefined();
    expect(settled).toBe(false);

    release();
    await slowRefetch;
    expect(settled).toBe(true);
  });

  test("agents: create, update, pin, hide, callback token and delete update the cache at once before background invalidation lands", () => {
    const client = new QueryClient();
    const general = makeBot("general", "General Assistant");
    const expense = makeBot("expense", "Expense Review");

    client.setQueryData(["agents", "list", { hidden: false }], [general]);
    client.setQueryData(["agents", "list", { hidden: true }], []);

    // 1. Create / duplicate puts the new Bot in detail and on its list at once
    putNewBotInCache(client, expense);
    inBackground(client.invalidateQueries({ queryKey: ["agents"] }));

    expect(
      client.getQueryData<AgentProfile>(["agents", "detail", "expense"])?.name,
    ).toBe("Expense Review");
    expect(
      client
        .getQueryData<AgentProfile[]>(["agents", "list", { hidden: false }])
        ?.map((b) => b.id),
    ).toEqual(["general", "expense"]);

    // 2. Rename / update updates both detail and every list
    const renamed = { ...expense, name: "Receipts & Expenses" };
    putBotInCache(client, renamed);
    expect(
      client.getQueryData<AgentProfile>(["agents", "detail", "expense"])?.name,
    ).toBe("Receipts & Expenses");
    expect(
      client
        .getQueryData<AgentProfile[]>(["agents", "list", { hidden: false }])
        ?.find((b) => b.id === "expense")?.name,
    ).toBe("Receipts & Expenses");

    // 3. Pinning and callback token update detail and lists in place
    patchBotInCache(client, "expense", {
      pinned: true,
      hasCallbackToken: true,
    });
    expect(
      client.getQueryData<AgentProfile>(["agents", "detail", "expense"])
        ?.pinned,
    ).toBe(true);
    expect(
      client.getQueryData<AgentProfile>(["agents", "detail", "expense"])
        ?.hasCallbackToken,
    ).toBe(true);

    // 4. Hiding patches the Bot and drops it from the visible list at once
    patchBotInCache(client, "expense", { hidden: true });
    dropBotFromListCache(client, "expense", false);
    expect(
      client
        .getQueryData<AgentProfile[]>(["agents", "list", { hidden: false }])
        ?.map((b) => b.id),
    ).toEqual(["general"]);

    // 5. Deleting removes the Bot from every list at once
    removeBotFromListsCache(client, "general");
    expect(
      client.getQueryData<AgentProfile[]>([
        "agents",
        "list",
        { hidden: false },
      ]),
    ).toEqual([]);
  });

  test("conversations: pinning, renaming and deleting update every cached list before marking lists invalidated", () => {
    const client = new QueryClient();
    const initialRoster: InfinitePages<ChannelPage> = {
      pages: [
        {
          channels: [
            {
              id: "c1",
              name: "Assistant channel",
              agentIds: ["a"],
              threadId: "t1",
              active: true,
              summary: null,
              lastMessage: "hello",
              lastMessageAt: "2026-08-25T12:00:00.000Z",
              lastMessageAgentId: "a",
              createdAt: "2026-08-25T11:00:00.000Z",
              pinned: false,
              lastReadAt: null,
            },
          ],
          nextCursor: null,
        },
      ],
      pageParams: [""],
    };

    client.setQueryData(["channels", "list"], initialRoster);
    client.setQueryData(["channels", "by-bot", "a"], initialRoster);
    client.setQueryData(["channels", "by-bot", "b"], {
      pages: [{ channels: [], nextCursor: null }],
      pageParams: [""],
    } satisfies InfinitePages<ChannelPage>);

    // Pinning patches the row and invalidates in background
    patchChannelRowsInCache(client, "c1", { pinned: true });
    inBackground(client.invalidateQueries({ queryKey: ["channels"] }));
    expect(
      client.getQueryData<InfinitePages<ChannelPage>>(["channels", "list"])
        ?.pages[0]?.channels[0]?.pinned,
    ).toBe(true);

    // Renaming writes the new summary into the rows BEFORE invalidating so that background lists
    // remain marked invalidated (the #3063 commit 3 ordering invariant)
    patchChannelRowsInCache(client, "c1", { summary: "Seeds" });
    inBackground(
      client.invalidateQueries({ queryKey: ["channels", "list"] }),
      client.invalidateQueries({ queryKey: ["channels", "search"] }),
      client.invalidateQueries({ queryKey: ["channels", "by-bot"] }),
    );
    expect(
      client.getQueryData<InfinitePages<ChannelPage>>(["channels", "list"])
        ?.pages[0]?.channels[0]?.summary,
    ).toBe("Seeds");
    expect(
      client.getQueryData<InfinitePages<ChannelPage>>([
        "channels",
        "by-bot",
        "a",
      ])?.pages[0]?.channels[0]?.summary,
    ).toBe("Seeds");
    expect(
      client.getQueryState(["channels", "by-bot", "b"])?.isInvalidated,
    ).toBe(true);

    // Deleting removes the row from all lists at once
    patchChannelRowsInCache(client, "c1", null);
    inBackground(client.invalidateQueries({ queryKey: ["channels", "list"] }));
    expect(
      client.getQueryData<InfinitePages<ChannelPage>>(["channels", "list"])
        ?.pages[0]?.channels,
    ).toEqual([]);
  });

  test("routines: create, update, enable switch and delete update the routine list at once; switch shows pressed value while pending and reverts on refusal", () => {
    const client = new QueryClient();
    const routine: RoutineRecord = {
      id: "r-brief",
      agentId: "general",
      schedule: "Weekdays at 09:00",
      cron: "0 9 * * 1-5",
      cadence: { repeat: "weekdays", time: "09:00", weekday: 1 },
      timezone: "UTC",
      instruction: "Send me the morning brief.",
      title: "Morning brief",
      channel: { id: "c-brief", name: null, title: "Brief", gone: false },
      dedicatedChannel: false,
      enabled: true,
      nextRunAt: "2999-01-01T09:00:00.000Z",
      lastRun: null,
      recentRuns: [],
    };

    client.setQueryData<RoutinesPage>(["routines", "list"], {
      routines: [routine],
      sweep: { lastSweptAt: null, working: true },
    });

    // While the switch write is in flight, shownRoutineEnabled immediately reflects the pressed value
    expect(
      shownRoutineEnabled(routine, {
        isPending: true,
        variables: { id: "r-brief", enabled: false },
      }),
    ).toBe(false);
    // Another row's switch is unaffected
    expect(
      shownRoutineEnabled(
        { id: "r-other", enabled: true },
        {
          isPending: true,
          variables: { id: "r-brief", enabled: false },
        },
      ),
    ).toBe(true);
    // If the server refuses (isPending becomes false without cache patch), the switch reverts
    expect(
      shownRoutineEnabled(routine, {
        isPending: false,
        variables: { id: "r-brief", enabled: false },
      }),
    ).toBe(true);

    // When the server answers `{ enabled: false }`, the cache updates at once
    patchRoutineEnabledInCache(client, "r-brief", false);
    inBackground(client.invalidateQueries({ queryKey: ["routines"] }));
    expect(
      client.getQueryData<RoutinesPage>(["routines", "list"])?.routines[0]
        ?.enabled,
    ).toBe(false);

    // Updating a routine replaces it in place
    putRoutineInCache(client, "r-brief", {
      ...routine,
      enabled: false,
      title: "Daily brief",
    });
    expect(
      client.getQueryData<RoutinesPage>(["routines", "list"])?.routines[0]
        ?.title,
    ).toBe("Daily brief");

    // Deleting a routine removes it from the list at once
    putRoutineInCache(client, "r-brief", null);
    expect(
      client.getQueryData<RoutinesPage>(["routines", "list"])?.routines,
    ).toEqual([]);
  });

  test("skills: saving and removing a skill updates the plugins page cache at once in alphabetical order", () => {
    const client = new QueryClient();
    const existingSkill: PluginSkill = {
      id: "find-a-document",
      slug: "find-a-document",
      ownerUserId: null,
      title: "Find a document",
      summary: "Search connected sources.",
      instructions: "Search.",
      origin: "catalogue",
      installedBy: null,
      grantedTo: [],
      tools: [],
    };
    client.setQueryData<PluginsPage>(["plugins", "page"], {
      catalogue: [],
      servers: [],
      skills: [existingSkill],
      botsMayCallBack: true,
      redirectUri: null,
      composioConfigured: false,
      authorizesPerAction: false,
    });

    const created = skillFromInput({
      slug: "audit-trail",
      title: "Audit trail",
      summary: "Inspect audit rows.",
      instructions: "Read the audit events.",
      tools: [],
    });
    putSkillInCache(client, created.slug, created);
    expect(
      client
        .getQueryData<PluginsPage>(["plugins", "page"])
        ?.skills.map((s) => s.slug),
    ).toEqual(["audit-trail", "find-a-document"]);

    putSkillInCache(client, "audit-trail", null);
    expect(
      client
        .getQueryData<PluginsPage>(["plugins", "page"])
        ?.skills.map((s) => s.slug),
    ).toEqual(["find-a-document"]);
  });

  test("credentials: creating and revoking a credential updates the vault list at once", () => {
    const client = new QueryClient();
    const first: CredentialStatus = {
      id: "cred-1",
      kind: "model",
      provider: "openai",
      keyId: "default",
      metadata: {},
      revokedAt: null,
    };
    client.setQueryData<CredentialStatus[]>(["credentials", "list"], [first]);

    const second: CredentialStatus = {
      id: "cred-2",
      kind: "connector",
      provider: "linear",
      keyId: "prod",
      metadata: {},
      revokedAt: null,
    };
    putCredentialInCache(client, second);
    expect(
      client
        .getQueryData<CredentialStatus[]>(["credentials", "list"])
        ?.map((c) => c.id),
    ).toEqual(["cred-1", "cred-2"]);

    const revokedFirst: CredentialStatus = {
      ...first,
      revokedAt: "2026-12-07T00:00:00.000Z",
    };
    putCredentialInCache(client, revokedFirst);
    expect(
      client.getQueryData<CredentialStatus[]>(["credentials", "list"])?.[0]
        ?.revokedAt,
    ).toBe("2026-12-07T00:00:00.000Z");
  });

  test("teams, people and projects: publishing/assigning team bots, changing person roles and updating projects answer at once", () => {
    const client = new QueryClient();

    // 1. Team Bots
    client.setQueryData<TeamBotsData>(["team-bots"], {
      teamBots: [],
      publishable: [{ id: "bot-1", name: "Expense Review", title: "Finance" }],
    });
    putTeamBotPublicationInCache(client, {
      botId: "bot-1",
      audience: "team",
      emails: [],
      groups: [],
    });
    expect(
      client
        .getQueryData<TeamBotsData>(["team-bots"])
        ?.teamBots.map((b) => b.id),
    ).toEqual(["bot-1"]);
    expect(
      client.getQueryData<TeamBotsData>(["team-bots"])?.publishable,
    ).toEqual([]);

    patchTeamBotAssignmentInCache(client, {
      botId: "bot-1",
      group: "finance",
    });
    expect(
      client.getQueryData<TeamBotsData>(["team-bots"])?.teamBots[0]
        ?.assignments,
    ).toEqual(["finance"]);

    removeTeamBotPublicationFromCache(client, "bot-1");
    expect(client.getQueryData<TeamBotsData>(["team-bots"])?.teamBots).toEqual(
      [],
    );
    expect(
      client
        .getQueryData<TeamBotsData>(["team-bots"])
        ?.publishable.map((b) => b.id),
    ).toEqual(["bot-1"]);

    // 2. People role switch (optimistic while pending, reverts on refusal, updates cache on success)
    const person: Person = {
      id: "u-1",
      email: "alex@example.com",
      name: "Alex",
      image: null,
      role: "user",
      providers: ["google"],
      lastSignedInAt: null,
      revoked: false,
      configuredAdmin: false,
    };
    client.setQueryData<InfinitePages<PeoplePage>>(
      ["people", "list", { search: "" }],
      {
        pages: [{ people: [person], nextCursor: null }],
        pageParams: [""],
      },
    );

    expect(
      shownPersonRole(person, {
        isPending: true,
        variables: { userId: "u-1", role: "admin" },
      }),
    ).toBe("admin");
    expect(
      shownPersonRole(person, {
        isPending: false,
        variables: { userId: "u-1", role: "admin" },
      }),
    ).toBe("user");

    putPersonInCache(client, { ...person, role: "admin" });
    expect(
      client.getQueryData<InfinitePages<PeoplePage>>([
        "people",
        "list",
        { search: "" },
      ])?.pages[0]?.people[0]?.role,
    ).toBe("admin");

    putNewPersonInCache(client, {
      ...person,
      id: "u-2",
      email: "sam@example.com",
      name: "Sam",
    });
    expect(
      client
        .getQueryData<InfinitePages<PeoplePage>>([
          "people",
          "list",
          { search: "" },
        ])
        ?.pages[0]?.people.map((p) => p.id),
    ).toEqual(["u-1", "u-2"]);

    // 3. Projects
    client.setQueryData<ProjectSummary[]>(["projects", "list"], []);
    const project: ProjectDetail = {
      id: "proj-1",
      name: "Q4 Launch",
      icon: null,
      description: "Launch plan",
      owner: { id: "u-1", name: "Ada" },
      agentCount: 0,
      channelCount: 0,
      fileCount: 0,
      lastActivityAt: null,
      canManage: true,
      instructions: "",
      agents: [],
    };
    putProjectInCache(client, project);
    expect(
      client.getQueryData<ProjectDetail>(["projects", "detail", "proj-1"])
        ?.name,
    ).toBe("Q4 Launch");
    expect(
      client
        .getQueryData<ProjectSummary[]>(["projects", "list"])
        ?.map((p) => p.id),
    ).toEqual(["proj-1"]);

    removeProjectFromCache(client, "proj-1");
    expect(client.getQueryData<ProjectSummary[]>(["projects", "list"])).toEqual(
      [],
    );
  });
});
