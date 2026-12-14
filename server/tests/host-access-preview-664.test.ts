import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createHostAccessBroker } from "../src/host-access/broker";
import { createHostAccessRoutes } from "../src/host-access/routes";
import type { HostAccessDesktopOperation } from "../src/host-access/schema";

/**
 * #664: the person's file preview. It reads a granted file with the same server path rule as the
 * host tool, without an approval card and without the agent's mode; the audit names the person.
 */

const act = {
  id: "user-a",
  email: "ana@example.test",
  name: "Ana",
  role: "user" as const,
};

function auditStore() {
  const events: AuditEventInput[] = [];
  return {
    events,
    store: {
      insert: async (event: AuditEventInput) => events.push(event),
    } as unknown as AuditStore,
  };
}

function appWith(
  broker: ReturnType<typeof createHostAccessBroker>,
  audit: ReturnType<typeof auditStore>,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/host-access",
    createHostAccessRoutes({
      broker,
      requireUser: async (context, next) => {
        context.set("actor", act);
        await next();
      },
      canUseBot: async (actor, botId) =>
        actor.id === "user-a" && botId === "bot-a",
      auditStore: audit.store,
    }),
  );
  return app;
}

function connectedBroker(
  grant: Parameters<
    ReturnType<typeof createHostAccessBroker>["restoreHeldGrants"]
  >[0][number],
) {
  const broker = createHostAccessBroker();
  broker.restoreHeldGrants([grant]);
  // The installation's own desktop announces itself; the route then has a worker to ask.
  broker.nextDesktopOperation(undefined, []);
  return broker;
}

async function preview(
  app: Hono<{ Variables: AppVariables }>,
  broker: ReturnType<typeof createHostAccessBroker>,
  body: Record<string, unknown>,
  answer: { ok: boolean; result?: unknown; error?: string },
) {
  const pending = app.request("/api/host-access/preview", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  let operation: HostAccessDesktopOperation | undefined;
  for (let attempt = 0; attempt < 20 && !operation; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    operation = broker
      .nextDesktopOperation()
      ?.operations.find((candidate) => candidate.kind === "read_file");
  }
  expect(operation).toBeDefined();
  broker.resolveDesktopOperation({
    operationId: operation!.operationId,
    ...answer,
  });
  return pending;
}

describe("the person's host file preview (#664)", () => {
  test("reads a range inside a live grant, with the person as the audit author", async () => {
    const audit = auditStore();
    const broker = connectedBroker({
      grantId: "grant-a",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "site",
      root: "/Users/ana/site",
    });
    const response = await preview(
      appWith(broker, audit),
      broker,
      {
        botId: "bot-a",
        grantId: "grant-a",
        path: "src/app.ts",
        startLine: 2,
        lineCount: 2,
      },
      { ok: true, result: "[lines 2-3 of 10]\nsegunda\nterceira" },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "ok",
      text: "segunda\nterceira",
      startLine: 2,
      endLine: 3,
      totalLines: 10,
      grantId: "grant-a",
    });
    expect(audit.events.at(-1)).toMatchObject({
      eventType: "computer.action_allowed",
      actorUserId: "user-a",
      initiator: { kind: "person" },
      targetType: "host_access",
      payload: {
        action: "host/read_file",
        bot: "bot-a",
        file: "src/app.ts",
        preview: true,
      },
    });
  });

  test("a path outside the grant is refused and never reaches the desktop", async () => {
    const audit = auditStore();
    const broker = connectedBroker({
      grantId: "grant-a",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "site",
      root: "/Users/ana/site",
    });
    const response = await appWith(broker, audit).request(
      "/api/host-access/preview",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          botId: "bot-a",
          path: "/Users/ana/other/secret.txt",
        }),
      },
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ status: "not_granted" });
    expect(broker.nextDesktopOperation()?.operations ?? []).toHaveLength(0);
    expect(audit.events).toHaveLength(0);
  });

  test("a file the desktop no longer has is not found", async () => {
    const audit = auditStore();
    const broker = connectedBroker({
      grantId: "grant-a",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "site",
      root: "/Users/ana/site",
    });
    const response = await preview(
      appWith(broker, audit),
      broker,
      { botId: "bot-a", path: "gone.ts" },
      { ok: false, error: "Host path is not a file." },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ status: "not_found" });
    expect(audit.events.at(-1)).toMatchObject({
      eventType: "computer.action_refused",
      payload: { preview: true, action: "host/read_file" },
    });
  });

  test("a file that is not UTF-8 is answered as binary, without a preview", async () => {
    const audit = auditStore();
    const broker = connectedBroker({
      grantId: "grant-a",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "site",
      root: "/Users/ana/site",
    });
    const response = await preview(
      appWith(broker, audit),
      broker,
      { botId: "bot-a", path: "logo.png" },
      { ok: false, error: "Host file is not UTF-8." },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "binary" });
    expect(audit.events.at(-1)).toMatchObject({
      eventType: "computer.action_refused",
      payload: { preview: true, action: "host/read_file" },
    });
  });

  test("without a connected desktop the answer is unavailable, not not_granted", async () => {
    const audit = auditStore();
    const broker = createHostAccessBroker();
    broker.restoreHeldGrants([
      {
        grantId: "grant-a",
        botId: "bot-a",
        actorId: "user-a",
        displayName: "site",
        root: "/Users/ana/site",
      },
    ]);
    const response = await appWith(broker, audit).request(
      "/api/host-access/preview",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ botId: "bot-a", path: "src/app.ts" }),
      },
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "unavailable" });
  });

  test("a Bot this person cannot use, and an out-of-range line range, are refused before the desktop", async () => {
    const audit = auditStore();
    const broker = connectedBroker({
      grantId: "grant-a",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "site",
      root: "/Users/ana/site",
    });
    const app = appWith(broker, audit);
    const other = await app.request("/api/host-access/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ botId: "bot-b", path: "src/app.ts" }),
    });
    expect(other.status).toBe(404);
    const huge = await app.request("/api/host-access/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        botId: "bot-a",
        path: "src/app.ts",
        startLine: 1,
        lineCount: 2001,
      }),
    });
    expect(huge.status).toBe(400);
    expect(broker.nextDesktopOperation()?.operations ?? []).toHaveLength(0);
  });
});
