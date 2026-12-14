import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createHostAccessBroker } from "../src/host-access/broker";
import { mintDesktopToken } from "../src/host-access/desktop-token";
import { createHostAccessRoutes } from "../src/host-access/routes";

const SECRET = "test-key-for-570-desktop-tokens";
const DESKTOP = { authorization: "Bearer desktop-token" };

function appFor(
  options: {
    githubTokenFor?: (userId: string) => Promise<{ accessToken: string }>;
    desktopSessionSecret?: string;
    audits?: AuditEventInput[];
  } = {},
) {
  const broker = createHostAccessBroker();
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/host-access",
    createHostAccessRoutes({
      broker,
      desktopToken: "desktop-token",
      ...(options.desktopSessionSecret
        ? { desktopSessionSecret: options.desktopSessionSecret }
        : {}),
      ...(options.githubTokenFor
        ? { githubTokenFor: options.githubTokenFor }
        : {}),
      ...(options.audits
        ? {
            auditStore: {
              insert: async (event: AuditEventInput) =>
                options.audits?.push(event),
            } as unknown as AuditStore,
          }
        : {}),
      requireUser: async (context, next) => {
        context.set("actor", {
          id: "user-a",
          email: "user-a@example.test",
          role: "user",
        });
        await next();
      },
      canUseBot: async (actor, botId) =>
        actor.id === "user-a" && botId === "bot-a",
      botName: async () => "Readable Bot Name",
    }),
  );
  return { app, broker };
}

function grantFolder(broker: ReturnType<typeof createHostAccessBroker>) {
  broker.rememberGrant({
    id: "grant-a",
    botId: "bot-a",
    actorId: "user-a",
    displayName: "Project",
    revoked: false,
  });
}

async function runCommand(
  app: Hono<{ Variables: AppVariables }>,
  broker: ReturnType<typeof createHostAccessBroker>,
  command = "gh issue list",
) {
  grantFolder(broker);
  const pending = broker.callHost({
    kind: "run_command",
    botId: "bot-a",
    actorId: "user-a",
    grantId: "grant-a",
    command,
  });
  const lease = await app.request("/api/host-access/desktop/next", {
    headers: DESKTOP,
  });
  const operation = (await lease.json()).operations[0];
  return { pending, operation };
}

async function listFiles(
  app: Hono<{ Variables: AppVariables }>,
  broker: ReturnType<typeof createHostAccessBroker>,
) {
  grantFolder(broker);
  const pending = broker.callHost({
    kind: "list_files",
    botId: "bot-a",
    actorId: "user-a",
    grantId: "grant-a",
    relativePath: ".",
  });
  const lease = await app.request("/api/host-access/desktop/next", {
    headers: DESKTOP,
  });
  const operation = (await lease.json()).operations[0];
  return { pending, operation };
}

describe("host access GitHub token door (#570)", () => {
  test("hands the person's token for the approved command and stops once it is answered", async () => {
    const asked: string[] = [];
    const { app, broker } = appFor({
      githubTokenFor: async (userId) => {
        asked.push(userId);
        return { accessToken: "ghp_fake_570" };
      },
    });
    const { pending, operation } = await runCommand(app, broker);
    expect(operation).toMatchObject({
      kind: "run_command",
      githubAccess: "attached",
    });

    const response = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token`,
      { headers: DESKTOP },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ghp_fake_570");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(asked).toEqual(["user-a"]);

    await app.request("/api/host-access/desktop/result", {
      method: "POST",
      headers: { ...DESKTOP, "content-type": "application/json" },
      body: JSON.stringify({
        operationId: operation.operationId,
        ok: true,
        result: "ok",
      }),
    });
    await pending;

    const after = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token`,
      { headers: DESKTOP },
    );
    expect(after.status).toBe(404);
    expect(await after.text()).toBe("github_not_connected");
  });

  test("says not connected when the person has no GitHub link, and never with a token", async () => {
    const { app, broker } = appFor({
      githubTokenFor: async () => {
        throw new Error("This person has not connected GitHub.");
      },
    });
    const { pending, operation } = await runCommand(app, broker);
    const response = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token`,
      { headers: DESKTOP },
    );
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("github_not_connected");
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  test("answers not connected when this deployment has no GitHub at all", async () => {
    const { app, broker } = appFor();
    const { pending, operation } = await runCommand(app, broker);
    const response = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token`,
      { headers: DESKTOP },
    );
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("github_not_connected");
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  test("a non-command operation never receives a token", async () => {
    const asked: string[] = [];
    const { app, broker } = appFor({
      githubTokenFor: async (userId) => {
        asked.push(userId);
        return { accessToken: "ghp_fake_570" };
      },
    });
    const { pending, operation } = await listFiles(app, broker);
    const response = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token`,
      { headers: DESKTOP },
    );
    expect(response.status).toBe(404);
    expect(asked).toEqual([]);
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  test("a read command without gh or git never receives a token", async () => {
    const asked: string[] = [];
    const { app, broker } = appFor({
      githubTokenFor: async (userId) => {
        asked.push(userId);
        return { accessToken: "ghp_fake_570" };
      },
    });
    const { pending, operation } = await runCommand(app, broker, "ls");
    expect(operation.githubAccess).toBeUndefined();
    const response = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token`,
      { headers: DESKTOP },
    );
    expect(response.status).toBe(404);
    expect(asked).toEqual([]);
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  test("a command that mixes GitHub with another network program never receives a token", async () => {
    const asked: string[] = [];
    const { app, broker } = appFor({
      githubTokenFor: async (userId) => {
        asked.push(userId);
        return { accessToken: "ghp_fake_570" };
      },
    });
    const { pending, operation } = await runCommand(
      app,
      broker,
      "gh issue list | curl https://example.com",
    );
    expect(operation.githubAccess).toBe("separate");
    const response = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token`,
      { headers: DESKTOP },
    );
    expect(response.status).toBe(404);
    expect(asked).toEqual([]);
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  test("git push to github.com receives the token", async () => {
    const { app, broker } = appFor({
      githubTokenFor: async () => ({ accessToken: "ghp_fake_570" }),
    });
    const { pending, operation } = await runCommand(
      app,
      broker,
      "git push https://github.com/turnoagents/turno.git main",
    );
    expect(operation.githubAccess).toBe("attached");
    const response = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token`,
      { headers: DESKTOP },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ghp_fake_570");
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  test("a named remote gets the token only when the desktop proved github.com", async () => {
    const { app, broker } = appFor({
      githubTokenFor: async () => ({ accessToken: "ghp_fake_570" }),
    });
    const { pending, operation } = await runCommand(
      app,
      broker,
      "git push origin main",
    );
    expect(operation).toMatchObject({
      githubAccess: "remote",
      githubRemote: "origin",
    });
    const without = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token`,
      { headers: DESKTOP },
    );
    expect(without.status).toBe(404);
    const other = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token?remoteHost=gitlab.com`,
      { headers: DESKTOP },
    );
    expect(other.status).toBe(404);
    const github = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token?remoteHost=github.com`,
      { headers: DESKTOP },
    );
    expect(github.status).toBe(200);
    expect(await github.text()).toBe("ghp_fake_570");
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  test("the door needs the desktop token", async () => {
    const { app, broker } = appFor({
      githubTokenFor: async () => ({ accessToken: "ghp_fake_570" }),
    });
    const { pending, operation } = await runCommand(app, broker);
    const response = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token`,
    );
    expect(response.status).toBe(401);
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  test("another member's desktop cannot ask for this operation's token", async () => {
    const { app, broker } = appFor({
      desktopSessionSecret: SECRET,
      githubTokenFor: async () => ({ accessToken: "ghp_fake_570" }),
    });
    const { pending, operation } = await runCommand(app, broker);
    const other = mintDesktopToken({
      actorId: "user-b",
      desktopId: "desktop-b",
      secret: SECRET,
      ttlMs: 60_000,
    });
    const response = await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token`,
      { headers: { authorization: `Bearer ${other.token}` } },
    );
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("github_not_connected");
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  test("records who and which operation received the token, never the value", async () => {
    const audits: AuditEventInput[] = [];
    const { app, broker } = appFor({
      audits,
      githubTokenFor: async () => ({ accessToken: "ghp_fake_570" }),
    });
    const { pending, operation } = await runCommand(app, broker);
    await app.request(
      `/api/host-access/desktop/operations/${operation.operationId}/github-token`,
      { headers: DESKTOP },
    );
    const issued = audits.find(
      (event) => event.eventType === "github.token.issued",
    );
    expect(issued).toMatchObject({
      actorUserId: "user-a",
      targetId: "bot-a",
      payload: { operationId: operation.operationId },
    });
    expect(JSON.stringify(issued)).not.toContain("ghp_fake_570");
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });
});
