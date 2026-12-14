import { describe, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { hostAccessGrants } from "../src/db/schema";
import { createHostAccessAdminRoutes } from "../src/host-access/admin-routes";
import { createHostAccessBroker } from "../src/host-access/broker";
import { mintDesktopToken } from "../src/host-access/desktop-token";
import {
  createFolderGrantPolicy,
  type FolderGrantPolicy,
  folderGrantRefusal,
} from "../src/host-access/policy";
import type {
  HostAccessGrantRecord,
  HostAccessRegistry,
} from "../src/host-access/registry";
import { createHostAccessRoutes } from "../src/host-access/routes";

const SECRET = "test-key-for-551-desktop-tokens";
const ROOT = "/Users/ana/Projetos/site";

const actor = (id: string, role: "admin" | "user" = "user") => ({
  id,
  email: `${id}@example.test`,
  name: id === "user-a" ? "Ana Souza" : "Bruno Lima",
  role,
});

function auditStore() {
  const events: AuditEventInput[] = [];
  return {
    events,
    store: {
      insert: async (event: AuditEventInput) => events.push(event),
    } as unknown as AuditStore,
  };
}

function fakeRecord(
  overrides: Partial<HostAccessGrantRecord> = {},
): HostAccessGrantRecord {
  return {
    id: "grant-a",
    ownerUserId: "user-a",
    memberName: "Ana Souza",
    memberEmail: "user-a@example.test",
    botId: "bot-a",
    botName: "Atlas",
    displayName: "site",
    writable: false,
    grantedAt: new Date("2026-11-28T18:00:00Z"),
    lastSeenAt: new Date("2026-11-28T18:10:00Z"),
    revokedAt: null,
    revokedByUserId: null,
    endedReason: null,
    ...overrides,
  };
}

function fakeRegistry(records: HostAccessGrantRecord[] = [fakeRecord()]) {
  const calls: {
    recorded: unknown[];
    revoked: unknown[];
    stopped: unknown[];
    reconciled: unknown[];
  } = { recorded: [], revoked: [], stopped: [], reconciled: [] };
  const byId = new Map(records.map((record) => [record.id, record]));
  const registry = {
    async record(input: unknown) {
      calls.recorded.push(input);
    },
    async markSeen() {},
    async find(id: string) {
      return byId.get(id);
    },
    async isRevoked(id: string) {
      return byId.get(id)?.revokedAt != null;
    },
    async revoke(id: string, byUserId: string) {
      calls.revoked.push({ id, byUserId });
      const record = byId.get(id);
      if (record) {
        record.revokedAt = new Date();
        record.revokedByUserId = byUserId;
        record.endedReason = "revoked";
      }
      return record;
    },
    async stop(ownerUserId: string, byUserId: string) {
      calls.stopped.push({ ownerUserId, byUserId });
      return records.filter((record) => record.ownerUserId === ownerUserId);
    },
    async reconcileRestored(ownerUserId: string, held: string[]) {
      calls.reconciled.push({ ownerUserId, held });
      return [];
    },
    async list() {
      return { grants: records, nextCursor: null };
    },
  } as unknown as HostAccessRegistry;
  return { registry, calls, records };
}

function memberApp(options: {
  broker?: ReturnType<typeof createHostAccessBroker>;
  registry?: HostAccessRegistry;
  policy?: (actorId: string) => Promise<FolderGrantPolicy>;
  desktopToken?: string;
  desktopSessionSecret?: string;
  audit?: ReturnType<typeof auditStore>;
  actor?: ReturnType<typeof actor>;
}) {
  const broker = options.broker ?? createHostAccessBroker();
  const audit = options.audit ?? auditStore();
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/host-access",
    createHostAccessRoutes({
      broker,
      desktopToken: options.desktopToken ?? "desktop-token",
      ...(options.desktopSessionSecret
        ? { desktopSessionSecret: options.desktopSessionSecret }
        : {}),
      ...(options.registry ? { registry: options.registry } : {}),
      ...(options.policy ? { folderGrantPolicy: options.policy } : {}),
      requireUser: async (context, next) => {
        context.set("actor", options.actor ?? actor("user-a"));
        await next();
      },
      canUseBot: async (who, botId) =>
        (botId === "bot-a" && who.id === "user-a") ||
        (botId === "bot-b" && who.id === "user-b"),
      personOf: async () => ({ role: "user", revoked: false }),
      botName: async (botId) => (botId === "bot-a" ? "Atlas" : "Iris"),
      auditStore: audit.store,
    }),
  );
  return { app, broker, audit };
}

describe("the company folder policy (#551)", () => {
  test("the personal edition is open; a company off is refused with the design sentence", async () => {
    const personal = createFolderGrantPolicy({
      settings: async () => ({ membersCanGrantFolders: false }),
      capability: async () => false,
      workspaceMode: async () => "company",
      edition: () => "personal",
    });
    expect(await personal("user-a")).toEqual({ allowed: true, reason: null });

    const company = createFolderGrantPolicy({
      settings: async () => ({ membersCanGrantFolders: false }),
      capability: async () => true,
      workspaceMode: async () => "company",
      edition: () => "team",
    });
    expect(await company("user-a")).toEqual({
      allowed: false,
      reason: "admin",
    });
    expect(folderGrantRefusal("admin")).toContain(
      "Folders already approved keep working",
    );
  });

  test("the two existing capabilities are checked before a new folder", async () => {
    const policy = (useBots: boolean, localComputer: boolean) =>
      createFolderGrantPolicy({
        settings: async () => ({ membersCanGrantFolders: true }),
        capability: async (_id, capability) =>
          capability === "useBots" ? useBots : localComputer,
        workspaceMode: async () => "company",
        edition: () => "team",
      });
    expect(await policy(false, true)("user-a")).toEqual({
      allowed: false,
      reason: "use_bots",
    });
    expect(await policy(true, false)("user-a")).toEqual({
      allowed: false,
      reason: "local_computer",
    });
  });

  test("status carries the policy and POST refuses when the admin turned it off", async () => {
    const { app, broker } = memberApp({
      policy: async () => ({ allowed: false, reason: "admin" }),
    });
    broker.nextDesktopOperation();
    const status = await app.request("/api/host-access");
    expect(await status.json()).toMatchObject({
      policy: {
        canGrantFolders: false,
        reason: "admin",
        writesAlwaysAsk: true,
      },
    });
    const denied = await app.request("/api/host-access/grants", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ botId: "bot-a" }),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: folderGrantRefusal("admin") });
    expect(broker.statusFor("user-a").pending).toEqual([]);
  });
});

describe("the record (#551)", () => {
  test("a grant records the name and never the live path, in the registry or the audit", async () => {
    const audit = auditStore();
    const registry = fakeRegistry();
    const { app, broker } = memberApp({
      registry: registry.registry,
      audit,
      policy: async () => ({ allowed: true, reason: null }),
    });
    // A worker has polled, so the member's desktop is connected.
    broker.nextDesktopOperation("user-a");

    const request = app.request("/api/host-access/grants", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ botId: "bot-a" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const lease = broker.nextDesktopOperation("user-a");
    expect(lease?.operations[0]).toMatchObject({ kind: "choose_folder" });
    broker.resolveDesktopOperation(
      {
        operationId: lease!.operations[0]!.operationId,
        ok: true,
        grant: { grantId: "grant-a", displayName: "site", root: ROOT },
      },
      "user-a",
    );
    expect((await request).status).toBe(200);

    expect(registry.calls.recorded).toHaveLength(1);
    expect(registry.calls.recorded[0]).toMatchObject({
      id: "grant-a",
      ownerUserId: "user-a",
      displayName: "site",
    });
    expect(JSON.stringify(registry.calls.recorded)).not.toContain(ROOT);
    expect(JSON.stringify(audit.events)).not.toContain(ROOT);
    expect(audit.events.at(-1)).toMatchObject({
      eventType: "configuration.changed",
      targetType: "host_access",
      payload: { change: "host_folder_granted", folder: "site" },
    });
  });

  test("the table has no path, content or root column", () => {
    const columns = Object.keys(hostAccessGrants);
    expect(columns).not.toContain("root");
    expect(columns).not.toContain("path");
    expect(columns).not.toContain("content");
  });
});

describe("the member desktop token (#551)", () => {
  test("the session is bound to the member, and next only shows that member's work", async () => {
    const { app, broker } = memberApp({
      desktopSessionSecret: SECRET,
      actor: actor("user-a"),
    });
    const session = await app.request("/api/host-access/desktop/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ desktopId: "mac-a" }),
    });
    expect(session.status).toBe(200);
    const { token, actorId, desktopId } = (await session.json()) as {
      token: string;
      actorId: string;
      desktopId: string;
    };
    expect(actorId).toBe("user-a");
    expect(desktopId).toBe("mac-a");

    const mine = broker.requestFolderGrant({
      botId: "bot-a",
      botName: "Atlas",
      actorId: "user-a",
    });
    const theirs = broker.requestFolderGrant({
      botId: "bot-b",
      botName: "Iris",
      actorId: "user-b",
    });
    const lease = await app.request("/api/host-access/desktop/next", {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = (await lease.json()) as {
      operations: { operationId: string; actorId: string }[];
    };
    expect(body.operations[0]?.actorId).toBe("user-a");
    // Answering somebody else's operation with this token is refused.
    const otherOperation = broker.nextDesktopOperation("user-b");
    const refused = await app.request("/api/host-access/desktop/result", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        operationId: otherOperation!.operations[0]!.operationId,
        ok: true,
        grant: { grantId: "grant-b", displayName: "docs" },
      }),
    });
    expect(refused.status).toBe(403);

    broker.resolveDesktopOperation(
      {
        operationId: body.operations[0]!.operationId,
        ok: true,
        grant: { grantId: "grant-a", displayName: "site" },
      },
      "user-a",
    );
    broker.resolveDesktopOperation(
      {
        operationId: otherOperation!.operations[0]!.operationId,
        ok: true,
        grant: { grantId: "grant-b", displayName: "docs" },
      },
      "user-b",
    );
    await mine;
    await theirs;
  });

  test("restore only takes the member's own grants and refuses a revoked one", async () => {
    const registry = fakeRegistry([
      fakeRecord({
        id: "revoked",
        revokedAt: new Date(),
        endedReason: "revoked",
      }),
    ]);
    const { app, broker } = memberApp({
      registry: registry.registry,
      desktopSessionSecret: SECRET,
      actor: actor("user-a"),
    });
    const token = mintDesktopToken({
      actorId: "user-a",
      desktopId: "mac-a",
      secret: SECRET,
    }).token;
    const response = await app.request("/api/host-access/desktop/restore", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        grants: [
          {
            grantId: "grant-a",
            botId: "bot-a",
            actorId: "user-a",
            displayName: "site",
          },
          {
            grantId: "other",
            botId: "bot-b",
            actorId: "user-b",
            displayName: "docs",
          },
          {
            grantId: "revoked",
            botId: "bot-a",
            actorId: "user-a",
            displayName: "old",
          },
        ],
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ restored: ["grant-a"] });
    expect(broker.statusFor("user-b").grants).toEqual([]);
    expect(broker.statusFor("user-a").grants.map((grant) => grant.id)).toEqual([
      "grant-a",
    ]);
    expect(registry.calls.reconciled).toEqual([
      { ownerUserId: "user-a", held: ["grant-a"] },
    ]);
  });
});

describe("the admin page (#551)", () => {
  test("the admin sees the live path; a member does not see another member's folder", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-a",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "site",
      root: ROOT,
      revoked: false,
    });
    const { app } = memberApp({ broker, actor: actor("user-b") });
    const memberStatus = await (await app.request("/api/host-access")).json();
    expect(JSON.stringify(memberStatus)).not.toContain(ROOT);
    expect(memberStatus).toMatchObject({ grants: [] });
  });

  test("admin list, policy and revoke are admin-only and never put the path in the audit", async () => {
    const audit = auditStore();
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-a",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "site",
      root: ROOT,
      revoked: false,
    });
    const registry = fakeRegistry([
      fakeRecord({ id: "grant-a", displayName: "site" }),
    ]);
    const settings = {
      value: true,
      get: async () => ({ membersCanGrantFolders: settings.value }),
      set: async (value: boolean, _byUserId: string) => {
        settings.value = value;
      },
    };
    const app = new Hono<{ Variables: AppVariables }>();
    app.use("*", async (context, next) => {
      context.set("actor", actor("admin", "admin"));
      await next();
    });
    app.route(
      "/api/admin/host-access",
      createHostAccessAdminRoutes({
        registry: registry.registry,
        broker,
        requireAdmin: () => undefined,
        settings,
        workspaceMode: async () => "company",
        edition: () => "team",
        auditStore: audit.store,
      }),
    );
    const list = await app.request("/api/admin/host-access");
    expect(list.status).toBe(200);
    const body = await list.json();
    expect(JSON.stringify(body)).toContain(ROOT);
    expect(body).toMatchObject({
      policy: { membersCanGrantFolders: true },
      grants: [
        {
          id: "grant-a",
          folderName: "site",
          path: ROOT,
          live: true,
        },
      ],
    });

    const policy = await app.request("/api/admin/host-access/policy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ membersCanGrantFolders: false }),
    });
    expect(policy.status).toBe(200);
    expect(settings.value).toBe(false);
    expect(JSON.stringify(audit.events)).not.toContain(ROOT);
    expect(audit.events.at(-1)?.payload).toMatchObject({
      change: "host_folders_policy_changed",
      membersCanGrantFolders: false,
    });

    const revoke = await app.request("/api/admin/host-access/grants/grant-a", {
      method: "DELETE",
    });
    expect(revoke.status).toBe(204);
    expect(
      broker.allGrants().find((grant) => grant.id === "grant-a")?.revoked,
    ).toBe(true);
    expect(registry.calls.revoked).toEqual([
      { id: "grant-a", byUserId: "admin" },
    ]);
    expect(JSON.stringify(audit.events)).not.toContain(ROOT);
    expect(audit.events.at(-1)?.payload).toMatchObject({
      change: "host_folder_revoked",
      forUserId: "user-a",
    });
  });

  test("a member cannot reach the admin routes", async () => {
    const app = new Hono<{ Variables: AppVariables }>();
    app.use("*", async (context, next) => {
      context.set("actor", actor("user-a"));
      await next();
    });
    app.route(
      "/api/admin/host-access",
      createHostAccessAdminRoutes({
        registry: fakeRegistry().registry,
        broker: createHostAccessBroker(),
        requireAdmin: (context) =>
          context.json({ error: "Only an admin can do this." }, 403),
        settings: {
          get: async () => ({ membersCanGrantFolders: true }),
          set: async () => {},
        },
        workspaceMode: async () => "company",
        edition: () => "team",
      }),
    );
    const response = await app.request("/api/admin/host-access");
    expect(response.status).toBe(403);
  });
});

describe("the path never leaks", () => {
  test("no stage logs it", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const registry = fakeRegistry();
      const { app, broker } = memberApp({
        registry: registry.registry,
        policy: async () => ({ allowed: true, reason: null }),
      });
      broker.nextDesktopOperation("user-a");
      const request = app.request("/api/host-access/grants", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ botId: "bot-a" }),
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const lease = broker.nextDesktopOperation("user-a");
      broker.resolveDesktopOperation(
        {
          operationId: lease!.operations[0]!.operationId,
          ok: true,
          grant: { grantId: "grant-a", displayName: "site", root: ROOT },
        },
        "user-a",
      );
      await request;
      expect(log.mock.calls.flat().join(" ")).not.toContain(ROOT);
    } finally {
      log.mockRestore();
    }
  });
});
