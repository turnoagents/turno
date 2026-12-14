import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { websocket } from "../src/channels/socket";
import { loadConfig } from "../src/config";
import type { ComputerDeviceStore } from "../src/servers/device-store";
import { createPresenceHub } from "../src/servers/presence";
import { testEnvironment } from "./support/environment";

/**
 * #389 etapa 1 — the computer devices through the app's own routing, with the real config.
 *
 * WHY THIS EXISTS. The route tests build a `Hono` of their own and hand `createComputerDeviceRoutes`
 * an options object; the first review found that the object was never read, and that `factsFor` was
 * a lie told by the test (pontos 1 and 2). This one mounts through `createApp`, so what is proved is
 * what a request meets in the deployment: `OPENBOT_COMPUTER_DEVICES` parsed from the environment,
 * the session check in front, and the route refused or mounted exactly there.
 */

const ALLOWED = "user-allowed";

/** One device as the store answers it. */
function device(id: string) {
  return {
    id,
    label: "MacBook",
    platform: "macos" as const,
    confirmed: false,
    lastSeenAt: "2026-11-23T12:00:00.000Z",
    expiresAt: "2027-05-22T12:00:00.000Z",
    createdAt: "2026-11-23T12:00:00.000Z",
  };
}
const OTHER = "user-other";

function storeStub(
  calls: string[] = [],
  overrides: Partial<ComputerDeviceStore> = {},
): ComputerDeviceStore {
  const base: ComputerDeviceStore = {
    register: async (userId) => {
      calls.push(`register:${userId}`);
      return { device: device("d1"), token: "cd_once", replaced: [] };
    },
    list: async (userId) => {
      calls.push(`list:${userId}`);
      return [];
    },
    revoke: async () => ({ revoked: false }),
    confirm: async () => null,
    heartbeat: async () => ({
      ok: false,
      refusal: 4401,
      reason: "unauthorized",
    }),
    live: async () => null,
  } as ComputerDeviceStore;
  // The overrides win: they are what a case is about.
  return { ...base, ...overrides };
}

/** The app as `server/src/index.ts` builds it, with the device list read from the environment. */
function appWithDevices(
  /** A COMPLETE environment: `testEnvironment(overrides)` at the call site, never the overrides. */
  environment: Record<string, string | undefined>,
  store: ComputerDeviceStore,
  actor: string | null,
) {
  const auth = {
    handler: () => new Response(null, { status: 204 }),
    api: {
      getSession: async () =>
        actor ? { user: { id: actor, email: `${actor}@test.local` } } : null,
    },
  };
  /*
   * `createApp` takes its optional collaborators POSITIONALLY, and every one this test does not use
   * is named as undefined: a bare `undefined` array is what let the device object land two slots
   * early and the route never mount (the first run said 404 while everyone else said "fine").
   */
  const app = createApp(
    loadConfig(environment),
    auth as never,
    { rolesForUser: async () => ["user"] },
    undefined, // auditReader
    undefined, // credentialService
    undefined, // packageStatusReader
    undefined, // copilotHandler
    undefined, // computerGateway
    undefined, // computerPolicy
    undefined, // agentProfileStore
    undefined, // channelStore
    undefined, // channelEvents
    undefined, // auditStore
    undefined, // componentStore
    undefined, // pluginStore
    undefined, // sandboxedStore
    undefined, // threadIdentity
    undefined, // peopleStore
    undefined, // identityProviders
    undefined, // intentRouter
    undefined, // pageFrames
    undefined, // routineRunner
    undefined, // routineStore
    undefined, // onboardingStore
    undefined, // userInstructions
    undefined, // attachmentDatabase
    undefined, // hostAccessBroker
    undefined, // desktopHostToken
    undefined, // deploymentToolCaller
    undefined, // composio
    undefined, // modelProviderProxy
    undefined, // userPreferences
    undefined, // voiceSessions
    undefined, // learning
    undefined, // coworker
    undefined, // selfHostBanner
    undefined, // identity
    undefined, // identityGithubCallback
    undefined, // githubUserToken
    undefined, // profileStore
    undefined, // googleModelOAuth
    undefined, // deliveredParts
    undefined, // githubToken
    undefined, // betaStore
    undefined, // oauth
    undefined, // betaInvites
    undefined, // emailService
    undefined, // accountServers
    { store, presence: createPresenceHub() },
  );
  return app;
}

describe("the computer devices, mounted by the app", () => {
  test("a person named in OPENBOT_COMPUTER_DEVICES registers through the app's own route", async () => {
    const calls: string[] = [];
    const app = appWithDevices(
      testEnvironment({ OPENBOT_COMPUTER_DEVICES: `${ALLOWED},another` }),
      storeStub(calls),
      ALLOWED,
    );
    const response = await app.request(
      "http://openbot.test/api/computers/devices",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "MacBook" }),
      },
    );
    expect(response.status).toBe(201);
    expect(calls).toEqual([`register:${ALLOWED}`]);
  });

  test("a person outside the list gets the 404 an unmounted route gives", async () => {
    const calls: string[] = [];
    const app = appWithDevices(
      testEnvironment({ OPENBOT_COMPUTER_DEVICES: ALLOWED }),
      storeStub(calls),
      OTHER,
    );
    const response = await app.request(
      "http://openbot.test/api/computers/devices",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "MacBook" }),
      },
    );
    expect(response.status).toBe(404);
    // And the store was never reached, which is the half that was missing.
    expect(calls).toEqual([]);
  });

  test("an empty list leaves the feature unmounted altogether", async () => {
    const app = appWithDevices(testEnvironment(), storeStub(), ALLOWED);
    const response = await app.request(
      "http://openbot.test/api/computers/devices",
    );
    expect(response.status).toBe(404);
  });

  /*
   * THE PERSONAL EDITION HAS NO DEVICE LIST, whatever the environment says (review, ponto 6). It is
   * one person with one shared computer; a Mac registered there would be a second computer for a
   * deployment that is defined by having one. `loadConfig` empties the list, and the route is
   * therefore not mounted at all.
   */
  test("the personal edition does not mount it, even with the list set", async () => {
    /*
     * The personal validator refuses an identity provider and password auth, as it must: that
     * edition has nobody signing in. `e2e/run.ts` removes the same keys for the same reason.
     */
    // No identity provider and no password auth: this edition has nobody signing in.
    const personal: Record<string, string | undefined> = testEnvironment({
      OPENBOT_EDITION: "personal",
      OPENBOT_SINGLE_USER: "true",
      OPENBOT_COMPUTER_DEVICES: ALLOWED,
      // The one computer that edition runs; it never has to answer.
      AGENT_COMPUTER_URL: "http://127.0.0.1:59999",
      OPENBOT_PUBLIC_URL: "http://127.0.0.1:3010",
    });
    for (const key of [
      "GOOGLE_OAUTH_CLIENT_ID",
      "GOOGLE_OAUTH_CLIENT_SECRET",
      "BETTER_AUTH_URL",
      "BETTER_AUTH_SECRET",
      "OPENBOT_PASSWORD_AUTH",
    ])
      delete personal[key];

    const config = loadConfig(personal);
    expect(config.computerDeviceUserIds).toEqual([]);
    const app = appWithDevices(personal, storeStub(), ALLOWED);
    const response = await app.request(
      "http://openbot.test/api/computers/devices",
    );
    // Not mounted at all, so it is not the route's own 404 either.
    expect(response.status).toBe(404);
  });

  test("the session is still in front of it", async () => {
    const app = appWithDevices(
      testEnvironment({ OPENBOT_COMPUTER_DEVICES: ALLOWED }),
      storeStub(),
      null,
    );
    const response = await app.request(
      "http://openbot.test/api/computers/devices",
    );
    expect(response.status).toBe(401);
  });
});

describe("the Mac connects with its token alone", () => {
  /**
   * A Mac has the device token and no cookie, so the socket cannot be behind `requireUser` (review,
   * ponto 1). This opens a real WebSocket against a real server mounted by `createApp`, with the
   * session refusing everybody: what is proved is that the token alone connects it.
   */
  const openSocket = (port: number, headers: Record<string, string>) =>
    new Promise<{ opened: boolean; first: string }>((resolve) => {
      let opened = false;
      let first = "";
      // A message may arrive before `onopen` is delivered; either way the greeting is what counts.
      const socket = new WebSocket(
        `ws://127.0.0.1:${port}/api/computers/devices/socket`,
        { headers } as never,
      );
      socket.onopen = () => {
        opened = true;
      };
      socket.onmessage = (event) => {
        first = String(event.data);
        socket.close();
      };
      socket.onerror = () => {};
      socket.onclose = () => resolve({ opened: opened || first !== "", first });
      setTimeout(() => {
        try {
          socket.close();
        } catch {}
        resolve({ opened, first });
      }, 1_500);
    });

  test("a device token, and no session, opens the socket and greets it", async () => {
    const app = appWithDevices(
      testEnvironment({ OPENBOT_COMPUTER_DEVICES: ALLOWED }),
      storeStub(undefined, {
        heartbeat: async () => ({
          ok: true,
          userId: ALLOWED,
          device: device("d1"),
        }),
      }),
      // No session at all: the Mac has none.
      null,
    );
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request, instance) => app.fetch(request, instance),
      websocket: websocket as never,
    });
    const answer = await openSocket(server.port as number, {
      Authorization: "Bearer cd_x",
    });
    server.stop(true);
    expect(answer.first).toContain("hello");
  });
});
