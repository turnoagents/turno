import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createHostAccessBroker } from "../src/host-access/broker";
import {
  createHostAccessRoutes,
  DESKTOP_HOST_OFFLINE,
  NO_DESKTOP_HOST,
} from "../src/host-access/routes";
import { hostAccessTools } from "../src/host-access/tools";

function appFor(
  desktopToken: string | null = "desktop-token",
  expireApprovals?: (
    grantIds: readonly string[],
    before: Date,
    actorId?: string,
  ) => Promise<number>,
) {
  const broker = createHostAccessBroker();
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/host-access",
    createHostAccessRoutes({
      broker,
      desktopToken: desktopToken ?? undefined,
      ...(expireApprovals ? { expireApprovals } : {}),
      requireUser: async (context, next) => {
        context.set("actor", {
          id: "user-a",
          email: "user@example.test",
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

describe("host access routes", () => {
  test("a reopened desktop asks the server to expire its old host approvals (#577)", async () => {
    const asked: {
      grantIds: readonly string[];
      before: Date;
      actorId?: string;
    }[] = [];
    const { app } = appFor(
      "desktop-token",
      async (grantIds, before, actorId) => {
        asked.push({ grantIds, before, actorId });
        return 2;
      },
    );
    expect(
      (
        await app.request("/api/host-access/desktop/opened", {
          method: "POST",
          body: JSON.stringify({
            startedAt: 1_700_000_000_000,
            grantIds: ["g1"],
          }),
        })
      ).status,
    ).toBe(401);

    const response = await app.request("/api/host-access/desktop/opened", {
      method: "POST",
      headers: {
        authorization: "Bearer desktop-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        startedAt: 1_700_000_000_000,
        grantIds: ["g1", "g2"],
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ expired: 2, ended: 0 });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.grantIds).toEqual(["g1", "g2"]);
    expect(asked[0]?.before.getTime()).toBe(1_700_000_000_000);

    expect(
      (
        await app.request("/api/host-access/desktop/opened", {
          method: "POST",
          headers: {
            authorization: "Bearer desktop-token",
            "content-type": "application/json",
          },
          body: JSON.stringify({ startedAt: 0, grantIds: [] }),
        })
      ).status,
    ).toBe(400);
  });

  test("the poll echoes the desktop's features and an old poll keeps the last list (#642)", async () => {
    const { app, broker } = appFor();
    const opened = await app.request("/api/host-access/desktop/opened", {
      method: "POST",
      headers: {
        authorization: "Bearer desktop-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        startedAt: 1_700_000_000_000,
        grantIds: [],
        features: ["os.windows", "shell.bash", "run_command.background"],
      }),
    });
    expect(opened.status).toBe(200);

    // A restarted server learns the list again from the poll itself.
    const polled = await app.request(
      "/api/host-access/desktop/next?features=os.windows,shell.bash,run_command.background",
      { headers: { authorization: "Bearer desktop-token" } },
    );
    expect(await polled.json()).toMatchObject({
      features: ["os.windows", "shell.bash", "run_command.background"],
    });
    expect(broker.featuresFor()).toEqual([
      "os.windows",
      "shell.bash",
      "run_command.background",
    ]);

    // A desktop that does not repeat them is not forgotten on the next poll.
    const old = await app.request("/api/host-access/desktop/next", {
      headers: { authorization: "Bearer desktop-token" },
    });
    expect(await old.json()).toMatchObject({
      features: ["os.windows", "shell.bash", "run_command.background"],
    });

    const extra = await app.request(
      "/api/host-access/desktop/next?features=os.windows,unknown",
      { headers: { authorization: "Bearer desktop-token" } },
    );
    expect(await extra.json()).toMatchObject({ features: ["os.windows"] });
    const bad = await app.request("/api/host-access/desktop/next", {
      method: "POST",
      headers: {
        authorization: "Bearer desktop-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ features: [1] }),
    });
    expect(bad.status).toBe(400);
  });

  test("a run waiting on a native approval ends when the desktop reopens (#601)", async () => {
    const { app, broker } = appFor();
    broker.rememberGrant({
      id: "grant-live",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      root: "/Users/me/Project",
      revoked: false,
    });
    const waiting = broker.callHost({
      kind: "run_command",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-live",
      command: "echo ok > notes.txt",
      writable: true,
    });
    // The native box is up on the desktop that is about to restart.
    broker.nextDesktopOperation();

    const response = await app.request("/api/host-access/desktop/opened", {
      method: "POST",
      headers: {
        authorization: "Bearer desktop-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        // This process started after the approval was queued: its box is not that one.
        startedAt: Date.now() + 1_000,
        grantIds: ["grant-live"],
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ expired: 0, ended: 1 });
    await expect(waiting).rejects.toThrow(
      "the approval was lost when Turno reopened before it was answered.",
    );
  });

  test("a reopened desktop can adopt the folders this server still holds (#577)", async () => {
    const { app, broker } = appFor();
    broker.rememberGrant({
      id: "grant-live",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      root: "/Users/me/Project",
      revoked: false,
    });
    expect((await app.request("/api/host-access/desktop/grants")).status).toBe(
      401,
    );
    const response = await app.request("/api/host-access/desktop/grants", {
      headers: { authorization: "Bearer desktop-token" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      grants: [
        {
          grantId: "grant-live",
          botId: "bot-a",
          actorId: "user-a",
          displayName: "Project",
          root: "/Users/me/Project",
        },
      ],
    });
  });

  test("a folder that vanished on the desktop is ended on the server too (#577)", async () => {
    const { app, broker } = appFor();
    broker.rememberGrant({
      id: "grant-gone",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Gone",
      root: "/Users/me/Gone",
      revoked: false,
    });
    const response = await app.request("/api/host-access/desktop/restore", {
      method: "POST",
      headers: {
        authorization: "Bearer desktop-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        grants: [],
        dropped: [{ grantId: "grant-gone", actorId: "user-a" }],
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ restored: [] });
    expect(broker.statusFor("user-a").grants[0]?.revoked).toBe(true);
  });

  test("a personal restore ends the live rows the desktop did not hand back (#577)", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-held",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Held",
      root: "/Users/me/Held",
      revoked: false,
    });
    const reconciled: { owner: string | null; held: readonly string[] }[] = [];
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/host-access",
      createHostAccessRoutes({
        broker,
        desktopToken: "desktop-token",
        registry: {
          isRevoked: async () => false,
          record: async () => {},
          revoke: async () => {},
          reconcileRestored: async (owner, held) => {
            reconciled.push({ owner, held });
            return [];
          },
        } as never,
        personOf: async () => ({ role: "user", revoked: false }) as never,
        requireUser: async (context, next) => {
          context.set("actor", {
            id: "user-a",
            email: "user@example.test",
            role: "user",
          });
          await next();
        },
        canUseBot: async (actor, botId) =>
          actor.id === "user-a" && botId === "bot-a",
        botName: async () => "Readable Bot Name",
      }),
    );
    const response = await app.request("/api/host-access/desktop/restore", {
      method: "POST",
      headers: {
        authorization: "Bearer desktop-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        grants: [
          {
            grantId: "grant-held",
            botId: "bot-a",
            actorId: "user-a",
            displayName: "Held",
            root: "/Users/me/Held",
          },
        ],
        dropped: [],
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ restored: ["grant-held"] });
    expect(reconciled).toEqual([{ owner: "user-a", held: ["grant-held"] }]);
  });

  test("a personal restore with an empty list ends every live row (#620)", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-orphan",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Orphan",
      root: "/Users/me/Orphan",
      revoked: false,
    });
    const reconciled: { owner: string | null; held: readonly string[] }[] = [];
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/host-access",
      createHostAccessRoutes({
        broker,
        desktopToken: "desktop-token",
        registry: {
          isRevoked: async () => false,
          record: async () => {},
          revoke: async () => {},
          reconcileRestored: async (owner, held) => {
            reconciled.push({ owner, held });
            return [];
          },
        } as never,
        personOf: async () => ({ role: "user", revoked: false }) as never,
        requireUser: async (context, next) => {
          context.set("actor", {
            id: "user-a",
            email: "user@example.test",
            role: "user",
          });
          await next();
        },
        canUseBot: async (actor, botId) =>
          actor.id === "user-a" && botId === "bot-a",
        botName: async () => "Readable Bot Name",
      }),
    );
    const response = await app.request("/api/host-access/desktop/restore", {
      method: "POST",
      headers: {
        authorization: "Bearer desktop-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ grants: [], dropped: [] }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ restored: [] });
    expect(reconciled).toEqual([{ owner: null, held: [] }]);
  });

  test("desktop polling is bearer-token authenticated and leases queued operations", async () => {
    const { app, broker } = appFor();
    const grantRequest = broker.requestFolderGrant({
      botId: "bot-a",
      botName: "Bot A",
      actorId: "user-a",
    });

    expect((await app.request("/api/host-access/desktop/next")).status).toBe(
      401,
    );

    const response = await app.request("/api/host-access/desktop/next", {
      headers: { authorization: "Bearer desktop-token" },
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      operations: [
        { kind: "choose_folder", botId: "bot-a", actorId: "user-a" },
      ],
    });
    broker.resolveDesktopOperation({
      operationId: body.operations[0].operationId,
      ok: true,
      grant: {
        grantId: "grant-1",
        displayName: "Project",
        root: "/Users/me/Project",
      },
    });
    await grantRequest;
    expect(await (await app.request("/api/host-access")).json()).toMatchObject({
      grants: [
        {
          id: "grant-1",
          displayName: "Project",
          root: "/Users/me/Project",
        },
      ],
    });
  });

  test("status includes whether the desktop worker is connected", async () => {
    const { app, broker } = appFor();
    expect(await (await app.request("/api/host-access")).json()).toMatchObject({
      connected: false,
    });
    broker.nextDesktopOperation();
    expect(await (await app.request("/api/host-access")).json()).toMatchObject({
      connected: true,
    });
  });

  test("owner grant requests send the Bot's readable name to native", async () => {
    const { app, broker } = appFor();
    broker.nextDesktopOperation();
    const request = app.request("/api/host-access/grants", {
      method: "POST",
      body: JSON.stringify({ botId: "bot-a" }),
      headers: { "content-type": "application/json" },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const lease = await app.request("/api/host-access/desktop/next", {
      headers: { authorization: "Bearer desktop-token" },
    });
    const body = await lease.json();
    expect(body.operations[0]).toMatchObject({
      kind: "choose_folder",
      botName: "Readable Bot Name",
    });
    await app.request("/api/host-access/desktop/result", {
      method: "POST",
      headers: {
        authorization: "Bearer desktop-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        operationId: body.operations[0].operationId,
        ok: true,
        grant: { grantId: "grant-1", displayName: "Project" },
      }),
    });
    expect((await request).status).toBe(200);
  });

  test("owner routes do not let an admin-style caller pick for a Bot they cannot use", async () => {
    const { app } = appFor();
    const denied = await app.request("/api/host-access/grants", {
      method: "POST",
      body: JSON.stringify({ botId: "bot-b" }),
      headers: { "content-type": "application/json" },
    });
    expect(denied.status).toBe(404);
    expect(await denied.json()).toEqual({
      error: "That Bot is not available to you.",
    });
  });

  test("a grant result with a root makes its absolute path usable by the host tools", async () => {
    const { app, broker } = appFor();
    broker.nextDesktopOperation();
    const grantRequest = broker.requestFolderGrant({
      botId: "bot-a",
      botName: "Bot A",
      actorId: "user-a",
    });
    const lease = await app.request("/api/host-access/desktop/next", {
      headers: { authorization: "Bearer desktop-token" },
    });
    const body = (await lease.json()) as {
      operations: { operationId: string }[];
    };
    await app.request("/api/host-access/desktop/result", {
      method: "POST",
      headers: {
        authorization: "Bearer desktop-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        operationId: body.operations[0]!.operationId,
        ok: true,
        grant: {
          grantId: "grant-1",
          displayName: "Project",
          root: "/Users/me/Project",
        },
      }),
    });
    await grantRequest;

    const read = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
    }).find((tool) => tool.name === "host_read_file");
    if (!read) throw new Error("host_read_file was not offered");
    const answer = read.execute({ path: "/Users/me/Project/notes.md" });
    await Promise.resolve();
    const operation = broker.nextDesktopOperation();
    expect(operation?.operations[0]).toMatchObject({
      kind: "read_file",
      grantId: "grant-1",
      relativePath: "notes.md",
    });
    broker.resolveDesktopOperation({
      operationId: operation!.operations[0]!.operationId,
      ok: true,
      result: "hello",
    });
    expect(await answer).toContain("hello");
  });

  test("status says whether this OpenBot has a desktop host at all", async () => {
    expect(
      await (await appFor().app.request("/api/host-access")).json(),
    ).toMatchObject({ desktop: true, connected: false });
    expect(
      await (await appFor(null).app.request("/api/host-access")).json(),
    ).toMatchObject({ desktop: false, connected: false });
  });

  // A server not started by OpenBot Desktop (scripts/start.sh, a container) has no host to ask. The
  // request used to be queued for a desktop that could never poll, and failed two minutes later.
  test("a folder request without a desktop host is refused at once, and nothing is queued", async () => {
    const { app, broker } = appFor(null);
    const response = await app.request("/api/host-access/grants", {
      method: "POST",
      body: JSON.stringify({ botId: "bot-a" }),
      headers: { "content-type": "application/json" },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: NO_DESKTOP_HOST });
    expect(broker.statusFor("user-a").pending).toEqual([]);
  });

  test("a folder request while the desktop app is offline is refused at once, and nothing is queued", async () => {
    const { app, broker } = appFor();
    const response = await app.request("/api/host-access/grants", {
      method: "POST",
      body: JSON.stringify({ botId: "bot-a" }),
      headers: { "content-type": "application/json" },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: DESKTOP_HOST_OFFLINE });
    expect(broker.statusFor("user-a").pending).toEqual([]);
  });

  /*
   * #2663: the desktop holds this ask for up to 25 s instead of asking every second. An operation
   * queued while it waits answers it at once; an empty queue answers at the end of the wait, with
   * the header that says the ask was held; a client that hangs up releases the wait.
   */
  test("a held poll answers the moment an operation is queued (#2663)", async () => {
    const { app, broker } = appFor();
    broker.rememberGrant({
      id: "grant-held",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      root: "/Users/me/Project",
      revoked: false,
    });
    let answered = false;
    const held = app
      .request("/api/host-access/desktop/next?wait=5", {
        headers: { authorization: "Bearer desktop-token" },
      })
      .then((response) => {
        answered = true;
        return response;
      });
    await Bun.sleep(50);
    expect(answered).toBe(false);
    broker.revokeGrant("grant-held", "user-a");
    const response = await held;
    expect(response.headers.get("openbot-long-poll")).toBe("25");
    const body = (await response.json()) as {
      operations: { kind: string; grantId?: string }[];
    };
    expect(body.operations).toHaveLength(1);
    expect(body.operations[0]).toMatchObject({
      kind: "cancel",
      grantId: "grant-held",
    });
  });

  test("a held poll answers empty at the end of its wait (#2663)", async () => {
    const { app } = appFor();
    const started = Date.now();
    const response = await app.request(
      "/api/host-access/desktop/next?wait=0.05",
      {
        headers: { authorization: "Bearer desktop-token" },
      },
    );
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(40);
    expect(elapsed).toBeLessThan(1_000);
    expect(response.headers.get("openbot-long-poll")).toBe("25");
    expect(await response.json()).toMatchObject({ operations: [] });
  });

  test("a held poll lets go when the client disconnects (#2663)", async () => {
    const { app } = appFor();
    const controller = new AbortController();
    const request = new Request(
      "http://localhost/api/host-access/desktop/next?wait=5",
      {
        headers: { authorization: "Bearer desktop-token" },
        signal: controller.signal,
      },
    );
    const started = Date.now();
    setTimeout(() => controller.abort(), 50);
    const response = await app.request(request);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(await response.json()).toMatchObject({ operations: [] });
  });

  test("a poll that disconnects as work is queued leaves the work for the next poll (#2663)", async () => {
    const { app, broker } = appFor();
    broker.rememberGrant({
      id: "grant-abort",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      root: "/Users/me/Project",
      revoked: false,
    });
    const controller = new AbortController();
    const held = app.request(
      new Request("http://localhost/api/host-access/desktop/next?wait=5", {
        headers: { authorization: "Bearer desktop-token" },
        signal: controller.signal,
      }),
    );
    await Bun.sleep(50);
    /*
     * The race Pixel found: the work is queued and the client stops in the same turn. A poll that
     * leased the work here would hold it for the 15 s lease and then fail it; the next live poll
     * must receive it instead.
     */
    broker.revokeGrant("grant-abort", "user-a");
    controller.abort();
    const response = await held;
    expect(await response.json()).toMatchObject({ operations: [] });

    const next = await app.request("/api/host-access/desktop/next", {
      headers: { authorization: "Bearer desktop-token" },
    });
    const body = (await next.json()) as {
      operations: { kind: string; grantId?: string }[];
    };
    expect(body.operations).toHaveLength(1);
    expect(body.operations[0]).toMatchObject({
      kind: "cancel",
      grantId: "grant-abort",
    });
  });

  test("a poll without wait is answered at once (#2663)", async () => {
    const { app } = appFor();
    const started = Date.now();
    const response = await app.request("/api/host-access/desktop/next", {
      headers: { authorization: "Bearer desktop-token" },
    });
    expect(Date.now() - started).toBeLessThan(500);
    expect(response.headers.get("openbot-long-poll")).toBeNull();
    expect(await response.json()).toMatchObject({ operations: [] });
  });
});
