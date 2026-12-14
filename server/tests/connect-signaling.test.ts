import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSignalingToken } from "@openbot/shared/signaling-token";
import { Hono } from "hono";
import {
  type AppVariables,
  type AuthService,
  createRequireAccount,
  type RoleRepository,
} from "../src/auth/guards";
import type { InstallConfig } from "../src/config";
import { createConnectRoutes, personalComputerId } from "../src/connect/routes";
import { markRemoteActor } from "../src/remote/surface";

const SECRET = "account-signing-secret-test-0123456789";
const URL = "wss://signal.turnoagents.com/v1/signal";
const INSTALL = "installation-secret-0123456789abcdef";

function app(authorized = true) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.route(
    "/api/connect",
    createConnectRoutes({
      requireAccount: async (context, next) => {
        if (!authorized)
          return context.json({ error: "Authentication required." }, 401);
        context.set("actor", {
          id: "account-1",
          name: "Person",
          email: "person@example.com",
          role: "user",
        });
        await next();
      },
      secret: SECRET,
      signalingUrl: URL,
      computerDevices: {
        heartbeat: async (token) =>
          token === "computer-token"
            ? {
                ok: true as const,
                userId: "account-1",
                device: {
                  id: "computer-1",
                  label: "Mac",
                  platform: "darwin" as const,
                  confirmed: true,
                  lastSeenAt: new Date().toISOString(),
                  expiresAt: new Date(Date.now() + 60_000).toISOString(),
                  createdAt: new Date().toISOString(),
                },
              }
            : {
                ok: false as const,
                refusal: "bad_token" as const,
                reason: "no",
              },
      },
    }),
  );
  return routes;
}

function personalApp(
  ownerId = "account-1",
  install: InstallConfig = { token: INSTALL },
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.route(
    "/api/connect",
    createConnectRoutes({
      requireAccount: async (context, next) => {
        context.set("actor", {
          id: "account-1",
          name: "Person",
          email: "person@example.com",
          role: "user",
        });
        await next();
      },
      secret: SECRET,
      signalingUrl: URL,
      personal: { ownerId, install },
    }),
  );
  return routes;
}

describe("the account's signaling token route", () => {
  test("mints a token only for the signed-in actor", async () => {
    const response = await app().request("/api/connect/signaling-token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "phone", deviceId: "phone-1" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as {
      token: string;
      expiresAt: string;
      signalingUrl: string;
    };
    expect(body.signalingUrl).toBe(URL);
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now());
    const identity = readSignalingToken(body.token, SECRET);
    expect(identity?.accountId).toBe("account-1");
    expect(identity?.name).toBe("Person");
    expect(identity?.role).toBe("phone");
    expect(identity?.deviceId).toBe("phone-1");
    expect(identity?.accountRole).toBe("user");
  });

  test("without a signed-in person it is 401 and mints nothing", async () => {
    const response = await app(false).request("/api/connect/signaling-token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "phone", deviceId: "phone-1" }),
    });
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("token");
  });

  test("a phone cannot mint a computer token; a real computer token can", async () => {
    const refused = await app().request("/api/connect/signaling-token", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-turno-computer-token": "phone-token",
      },
      body: JSON.stringify({ role: "computer" }),
    });
    expect(refused.status).toBe(403);

    const computer = await app().request("/api/connect/signaling-token", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-turno-computer-token": "computer-token",
      },
      body: JSON.stringify({ role: "computer" }),
    });
    expect(computer.status).toBe(200);
    const body = (await computer.json()) as { token: string };
    const identity = readSignalingToken(body.token, SECRET);
    expect(identity?.role).toBe("computer");
    expect(identity?.computerId).toBe("computer-1");
  });

  test("personal mints with the installation secret, not a device list", async () => {
    const response = await personalApp().request(
      "/api/connect/signaling-token",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openbot-install-token": INSTALL,
        },
        body: JSON.stringify({ role: "computer" }),
      },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { token: string };
    const identity = readSignalingToken(body.token, SECRET);
    expect(identity?.role).toBe("computer");
    expect(identity?.accountId).toBe("account-1");
    expect(identity?.computerId).toBe(personalComputerId(INSTALL));
  });

  test("personal refuses without the secret, with the wrong one, and from another person", async () => {
    for (const [owner, headers] of [
      ["account-1", {}],
      [
        "account-1",
        { "x-openbot-install-token": "wrong-secret-0123456789abcdef" },
      ],
      ["owner-2", { "x-openbot-install-token": INSTALL }],
    ] as const) {
      const response = await personalApp(owner).request(
        "/api/connect/signaling-token",
        {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ role: "computer" }),
        },
      );
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain("tok");
    }
  });

  test("the phone's channel can never mint a personal computer token", async () => {
    const request = markRemoteActor(
      new Request("http://openbot.test/api/connect/signaling-token", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openbot-install-token": INSTALL,
        },
        body: JSON.stringify({ role: "computer" }),
      }),
      {
        id: "account-1",
        name: "Person",
        email: "person@example.com",
        role: "user",
      },
      "phone-1",
    );
    const response = await personalApp().request(request);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "local_only" });
  });

  test("a rotation keeps one computer id and changes it once, after confirmation", async () => {
    const directory = mkdtempSync(join(tmpdir(), "connect-rotation-"));
    const file = join(directory, "install-token");
    const current = "current-installation-secret-0123456789abcdef";
    const staged = "staged-installation-secret-0123456789abcdef";
    writeFileSync(file, current);
    writeFileSync(`${file}.next`, staged);
    const routes = personalApp("account-1", { file });
    const mint = async (secret: string) => {
      const response = await routes.request("/api/connect/signaling-token", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openbot-install-token": secret,
        },
        body: JSON.stringify({ role: "computer" }),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { token: string };
      return readSignalingToken(body.token, SECRET);
    };

    const fromCurrent = await mint(current);
    const fromStaged = await mint(staged);
    expect(fromCurrent?.computerId).toBe(fromStaged?.computerId);
    expect(fromCurrent?.computerId).toBe(personalComputerId(current));

    // Confirmed: the staged secret is current and the old one stops being accepted.
    writeFileSync(file, staged);
    rmSync(`${file}.next`);
    const after = await mint(staged);
    expect(after?.computerId).toBe(personalComputerId(staged));
    expect(after?.computerId).not.toBe(fromCurrent?.computerId);
    expect((await mint(staged))?.computerId).toBe(after?.computerId);

    const old = await routes.request("/api/connect/signaling-token", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-openbot-install-token": current,
      },
      body: JSON.stringify({ role: "computer" }),
    });
    expect(old.status).toBe(403);
    rmSync(directory, { recursive: true, force: true });
  });

  test("team without the device list still refuses the computer role", async () => {
    const routes = new Hono<{ Variables: AppVariables }>();
    routes.route(
      "/api/connect",
      createConnectRoutes({
        requireAccount: async (context, next) => {
          context.set("actor", {
            id: "account-1",
            name: "Person",
            email: "person@example.com",
            role: "user",
          });
          await next();
        },
        secret: SECRET,
        signalingUrl: URL,
      }),
    );
    const response = await routes.request("/api/connect/signaling-token", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-openbot-install-token": INSTALL,
        "x-turno-computer-token": "computer-token",
      },
      body: JSON.stringify({ role: "computer" }),
    });
    expect(response.status).toBe(403);
  });
});

/**
 * The account the cloud hands to a client: signed in, no workspace role (#302, brief 2).
 *
 * The guard under test is the real `createRequireAccount`; only the session store is a double, so
 * the 401/503/200 answers come from the same code the deployment mounts.
 */
function accountApp(
  options: {
    session?: boolean;
    role?: "user";
    centralFetch?: typeof fetch;
  } = {},
) {
  const auth: AuthService = {
    handler: async () => new Response(null),
    api: {
      getSession: async () =>
        options.session === false
          ? null
          : {
              user: {
                id: "guest-1",
                email: "guest@example.com",
                name: "Guest",
                ...(options.role ? { role: options.role } : {}),
              },
            },
    },
  };
  const roleRepository: RoleRepository = {
    rolesForUser: async () => (options.role ? [options.role] : []),
  };
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.route(
    "/api/connect",
    createConnectRoutes({
      requireAccount: createRequireAccount(auth, roleRepository),
      secret: SECRET,
      signalingUrl: URL,
      ...(options.centralFetch ? { centralFetch: options.centralFetch } : {}),
    }),
  );
  return routes;
}

describe("the phone's door for an account without a role", () => {
  test("a valid session with the second factor gets a phone token, with no role invented", async () => {
    const response = await accountApp().request(
      "/api/connect/signaling-token",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: "phone", deviceId: "phone-1" }),
      },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { token: string };
    const identity = readSignalingToken(body.token, SECRET);
    if (!identity) throw new Error("the minted token did not read back");
    expect(identity.accountId).toBe("guest-1");
    expect(identity.role).toBe("phone");
    expect(identity.deviceId).toBe("phone-1");
    // Absent, not "user": a role-less account does not become a member by asking for a token.
    expect(identity.accountRole).toBeUndefined();
  });

  test("without a session it is 401 and nothing is minted", async () => {
    const response = await accountApp({ session: false }).request(
      "/api/connect/signaling-token",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: "phone", deviceId: "phone-1" }),
      },
    );
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("token");
  });

  test("no second factor is asked: the token is minted all the same", async () => {
    /*
     * The phone's second factor is the approval on the computer (28/11), not the account's 2FA.
     * A role-less account with no factor must still be able to open the signaling room; otherwise
     * the invitation account cannot connect at all.
     */
    const response = await accountApp().request(
      "/api/connect/signaling-token",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: "phone", deviceId: "phone-1" }),
      },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { token: string };
    expect(readSignalingToken(body.token, SECRET)?.role).toBe("phone");
  });

  test("the computer list is fetched from the central with a token for this account and phone", async () => {
    let seen: { url: string; authorization: string } | undefined;
    const centralFetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      seen = {
        url: String(input),
        authorization: new Headers(init?.headers).get("authorization") ?? "",
      };
      return Response.json({
        computers: [
          {
            computerId: "computer-1",
            name: "Mac",
            publicKeyJwk: { kty: "EC", crv: "P-256", x: "x", y: "y" },
          },
        ],
      });
    }) as typeof fetch;

    const response = await accountApp({ centralFetch }).request(
      "/api/connect/computers?deviceId=phone-1",
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      computers: [{ computerId: "computer-1", name: "Mac" }],
    });
    expect(seen?.url).toBe("https://signal.turnoagents.com/v1/computers");
    const bearer = seen?.authorization.replace(/^Bearer /, "") ?? "";
    const identity = readSignalingToken(bearer, SECRET);
    expect(identity?.accountId).toBe("guest-1");
    expect(identity?.deviceId).toBe("phone-1");
    expect(identity?.role).toBe("phone");
  });

  test("the computer list asks for a valid device id, not for a second factor", async () => {
    const centralFetch = (async () =>
      Response.json({ computers: [] })) as typeof fetch;
    const listed = await accountApp({ centralFetch }).request(
      "/api/connect/computers?deviceId=phone-1",
    );
    expect(listed.status).toBe(200);

    const noDevice = await accountApp().request("/api/connect/computers");
    expect(noDevice.status).toBe(422);
    expect(await noDevice.json()).toMatchObject({ code: "device_invalid" });
  });

  test("a central refusal reaches the screen as it is, and a silent central is 502", async () => {
    const refused = await accountApp({
      centralFetch: (async () =>
        Response.json(
          { error: "Unauthorized." },
          { status: 401 },
        )) as typeof fetch,
    }).request("/api/connect/computers?deviceId=phone-1");
    expect(refused.status).toBe(401);
    expect(await refused.json()).toMatchObject({ error: "Unauthorized." });

    const unavailable = await accountApp({
      centralFetch: (async () => {
        throw new TypeError("network");
      }) as typeof fetch,
    }).request("/api/connect/computers?deviceId=phone-1");
    expect(unavailable.status).toBe(502);
    expect(await unavailable.json()).toMatchObject({
      code: "central_unavailable",
    });
  });

  test("the phone's door never opens from the remote surface", async () => {
    const request = markRemoteActor(
      new Request("http://openbot.test/api/connect/computers?deviceId=phone-1"),
      {
        id: "guest-1",
        name: "Guest",
        email: "guest@example.com",
        role: "user",
      },
      "phone-1",
    );
    const response = await accountApp().request(request);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "local_only" });
  });
});
