import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { sealGithubDeviceFlow } from "../src/identity/github-device";
import {
  type GithubDeviceRouteDeps,
  githubDeviceRoutes,
} from "../src/identity/github-device-routes";

const KEY = Buffer.alloc(32, 7).toString("base64");

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function testApp(deps: Omit<GithubDeviceRouteDeps, "encryptionKey">) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", async (context, next) => {
    context.set("actor", { id: "person-1" } as never);
    await next();
  });
  app.route(
    "/api/identity/github/device",
    githubDeviceRoutes({ ...deps, encryptionKey: KEY }),
  );
  return app;
}

function githubFetch(input: {
  polls?: Response[];
  start?: Response;
  user?: Response;
}): typeof fetch {
  const polls = [...(input.polls ?? [])];
  return (async (url: string | URL | Request) => {
    const address = String(url);
    if (address.includes("/login/device/code"))
      return (
        input.start ??
        json({
          device_code: "device-secret",
          user_code: "WDJB-MJHT",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        })
      );
    if (address.includes("/login/oauth/access_token"))
      return polls.shift() ?? json({ error: "authorization_pending" });
    if (address.includes("api.github.com/user"))
      return input.user ?? json({ id: 7, login: "octocat" });
    throw new Error(`unexpected address ${address}`);
  }) as typeof fetch;
}

function stores() {
  const created: Array<Record<string, unknown>> = [];
  const links: Array<Record<string, unknown>> = [];
  return {
    created,
    links,
    credentials: {
      create: async (input: Record<string, unknown>) => {
        created.push(input);
        return { id: "cred-1" };
      },
      revoke: async () => {},
    },
    identity: {
      linkVerified: async (
        source: Record<string, unknown>,
        userId: string,
        options: Record<string, unknown>,
      ) => {
        links.push({ source, userId, options });
        return { id: "link-1" };
      },
    },
  };
}

describe("the device-flow routes (#571)", () => {
  test("starts a flow without ever returning the device code", async () => {
    const { credentials, identity } = stores();
    const app = testApp({
      clientId: "client-public",
      credentials,
      identity,
      fetchImpl: githubFetch({}),
    });
    const response = await app.request("/api/identity/github/device", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      device: Record<string, unknown>;
    };
    expect(body.device).toMatchObject({
      userCode: "WDJB-MJHT",
      verificationUri: "https://github.com/login/device",
      interval: 5,
      expiresIn: 900,
    });
    expect(typeof body.device.flowId).toBe("string");
    expect(JSON.stringify(body)).not.toContain("device-secret");
  });

  test("polls pending, then stores the same credential and link the web flow does", async () => {
    const { credentials, identity, created, links } = stores();
    const app = testApp({
      clientId: "client-public",
      credentials,
      identity,
      fetchImpl: githubFetch({
        polls: [
          json({ error: "authorization_pending" }),
          json({
            access_token: "ghu-access",
            expires_in: 28800,
            refresh_token: "ghr-refresh",
            refresh_token_expires_in: 15897600,
          }),
        ],
      }),
    });
    const started = (await (
      await app.request("/api/identity/github/device", { method: "POST" })
    ).json()) as { device: { flowId: string } };

    const pending = await app.request(
      `/api/identity/github/device/${encodeURIComponent(started.device.flowId)}`,
    );
    expect(await pending.json()).toEqual({ status: "pending" });

    const connected = await app.request(
      `/api/identity/github/device/${encodeURIComponent(started.device.flowId)}`,
    );
    expect(await connected.json()).toEqual({
      status: "connected",
      login: "octocat",
    });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      kind: "connector",
      provider: "github-user-token",
    });
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      source: { provider: "github", subject: "7" },
      userId: "person-1",
      options: { method: "oauth", handle: "octocat" },
    });
  });

  test("a flow sealed for another person is expired, not polled", async () => {
    const { credentials, identity } = stores();
    const other = await sealGithubDeviceFlow(
      {
        userId: "person-2",
        deviceCode: "device-secret",
        interval: 5,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      KEY,
    );
    const app = testApp({
      clientId: "client-public",
      credentials,
      identity,
      fetchImpl: githubFetch({}),
    });
    const response = await app.request(
      `/api/identity/github/device/${encodeURIComponent(other)}`,
    );
    expect(await response.json()).toEqual({ status: "expired" });
  });

  test("a disabled app is a 502 with its own code", async () => {
    const { credentials, identity } = stores();
    const app = testApp({
      clientId: "client-public",
      credentials,
      identity,
      fetchImpl: githubFetch({
        start: json({ error: "device_flow_disabled" }),
      }),
    });
    const response = await app.request("/api/identity/github/device", {
      method: "POST",
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      code: "device_flow_disabled",
    });
  });
});
