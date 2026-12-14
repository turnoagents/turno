import { expect, test } from "bun:test";
import { createHermesOAuth } from "../src/agents/hermes-oauth";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

test("device login returns only public fields, then closes the private router", async () => {
  let closed = 0;
  let approved = false;
  let connected = false;
  const calls: string[] = [];
  const oauth = createHermesOAuth(async () => ({
    async request(path, method) {
      calls.push(`${method ?? "GET"} ${path}`);
      if (path.endsWith("/start"))
        return {
          session_id: "private-session",
          user_code: "TEST-123",
          verification_url: "https://auth.openai.com/codex/device",
          expires_in: 60,
          poll_interval: 5,
          access_token: "NEVER-EXPOSE",
        };
      if (path.includes("/poll/")) {
        if (approved) connected = true;
        return {
          status: approved ? "approved" : "pending",
          access_token: "NEVER-EXPOSE",
        };
      }
      if (path.startsWith("/openbot/pool")) return { connected };
      if (method === "DELETE") {
        connected = false;
        return { ok: true };
      }
      throw new Error("unexpected request");
    },
    close() {
      closed++;
    },
  }));
  const start = await oauth.start();
  expect(start).toEqual({
    state: "pending",
    userCode: "TEST-123",
    verificationUrl: "https://auth.openai.com/codex/device",
    expiresIn: 60,
    pollInterval: 5,
  });
  expect(JSON.stringify(start)).not.toContain("NEVER-EXPOSE");
  expect(JSON.stringify(start)).not.toContain("private-session");
  expect(await oauth.poll()).toEqual({ state: "pending" });
  approved = true;
  expect(await oauth.poll()).toEqual({ state: "connected" });
  expect(await oauth.connected("openai-codex")).toBe(true);
  await expect(oauth.logout("openai-codex")).rejects.toThrow(
    "Could not disconnect the model account safely.",
  );
  expect(await oauth.connected("openai-codex")).toBe(true);
  expect(closed).toBe(3);
  expect(calls).not.toContain("DELETE /api/providers/oauth/openai-codex");
});

test("a configured disconnect goes through the fence and reports the account disconnected", async () => {
  const actors: string[] = [];
  const oauth = createHermesOAuth(
    async () => ({
      async request() {
        return { connected: true };
      },
      close() {},
    }),
    {
      disconnect: async (actorUserId) => {
        actors.push(actorUserId);
        return { connected: false };
      },
    },
  );
  expect(await oauth.logout("openai-codex", "admin-1")).toEqual({
    connected: false,
  });
  expect(actors).toEqual(["admin-1"]);
});

test("a failed disconnect keeps the account observable and reports no success", async () => {
  const oauth = createHermesOAuth(
    async () => ({
      async request(path) {
        if (path.startsWith("/openbot/pool")) return { connected: true };
        return { ok: true };
      },
      close() {},
    }),
    {
      disconnect: async () => {
        throw new Error("gateway did not restart");
      },
    },
  );
  await expect(oauth.logout("openai-codex", "admin-1")).rejects.toThrow(
    "Could not disconnect the model account safely.",
  );
  expect(await oauth.connected("openai-codex")).toBe(true);
});

test("unexpected device URL and raw provider errors are not exposed", async () => {
  let closed = false;
  const oauth = createHermesOAuth(async () => ({
    async request() {
      return {
        session_id: "s",
        user_code: "ABC",
        verification_url: "https://attacker.invalid/",
        expires_in: 60,
      };
    },
    close() {
      closed = true;
    },
  }));
  await expect(oauth.start()).rejects.toThrow("Could not start model sign-in.");
  expect(closed).toBe(true);
});

test("all account endpoints reject guests and non-admins before invoking Hermes", async () => {
  let calls = 0;
  const service = createHermesOAuth(async () => {
    calls++;
    throw new Error("should not run");
  });
  const makeApp = (identity: "guest" | "user" | "admin") => {
    const args = new Array(createApp.length) as unknown as Parameters<
      typeof createApp
    >;
    args[0] = loadConfig(testEnvironment());
    args[1] = {
      handler: () => new Response(null, { status: 204 }),
      api: {
        getSession: async () =>
          identity === "guest"
            ? null
            : {
                user: {
                  id: identity,
                  email: `${identity}@example.test`,
                  name: identity,
                },
              },
      },
    } as never;
    args[2] = { rolesForUser: async () => [identity] } as never;
    args[34] = { hermesOAuth: service };
    return createApp(...args);
  };
  for (const [method, path] of [
    ["POST", "/start"],
    ["GET", "/poll"],
    ["DELETE", "/session"],
    ["GET", ""],
    ["DELETE", ""],
  ]) {
    const url = `http://localhost:3001/api/admin/model-accounts/chatgpt${path}`;
    expect((await makeApp("guest").request(url, { method })).status).toBe(401);
    expect((await makeApp("user").request(url, { method })).status).toBe(403);
  }
  expect(calls).toBe(0);
  const result = await makeApp("admin").request(
    "http://localhost:3001/api/admin/model-accounts/chatgpt/start",
    { method: "POST" },
  );
  expect(result.status).toBe(409);
  expect(calls).toBe(1);
  expect(await result.text()).not.toContain("should not run");
});

test("an admin logout passes the actor to the configured disconnect", async () => {
  const actors: string[] = [];
  const service = createHermesOAuth(
    async () => ({
      async request() {
        return { connected: true };
      },
      close() {},
    }),
    {
      disconnect: async (actorUserId) => {
        actors.push(actorUserId);
        return { connected: false };
      },
    },
  );
  const args = new Array(createApp.length) as unknown as Parameters<
    typeof createApp
  >;
  args[0] = loadConfig(testEnvironment());
  args[1] = {
    handler: () => new Response(null, { status: 204 }),
    api: {
      getSession: async () => ({
        user: {
          id: "admin-1",
          email: "admin@example.test",
          name: "admin",
        },
      }),
    },
  } as never;
  args[2] = { rolesForUser: async () => ["admin"] } as never;
  args[34] = { hermesOAuth: service };
  const app = createApp(...args);
  const response = await app.request(
    "http://localhost:3001/api/admin/model-accounts/chatgpt",
    { method: "DELETE" },
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ connected: false });
  expect(actors).toEqual(["admin-1"]);
});

test("concurrent starts admit exactly one private session", async () => {
  let spawned = 0;
  let close = 0;
  const oauth = createHermesOAuth(async () => {
    spawned++;
    return {
      async request(path) {
        return path.endsWith("/start")
          ? {
              session_id: "sid",
              user_code: "FAKE-123",
              verification_url: "https://auth.openai.com/codex/device",
              expires_in: 60,
            }
          : { ok: true };
      },
      close() {
        close++;
      },
    };
  });
  const results = await Promise.allSettled([oauth.start(), oauth.start()]);
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(
    1,
  );
  expect(spawned).toBe(1);
  expect(await oauth.cancel()).toEqual({ state: "cancelled" });
  expect(close).toBe(1);
});

test("a completed sign-in shuts down without a browser poll and remains observable", async () => {
  let closed = 0;
  const oauth = createHermesOAuth(async () => ({
    async request(path) {
      if (path.endsWith("/start"))
        return {
          session_id: "s",
          user_code: "FAKE-1",
          verification_url: "https://auth.openai.com/codex/device",
          expires_in: 10,
          poll_interval: 1,
        };
      return { status: "approved" };
    },
    close() {
      closed++;
    },
  }));
  await oauth.start();
  await new Promise((resolve) => setTimeout(resolve, 1250));
  expect(closed).toBe(1);
  expect(await oauth.poll()).toEqual({ state: "connected" });
});

test("logout fails closed without touching the pool until cache eviction is supported", async () => {
  let spawned = 0;
  const oauth = createHermesOAuth(async () => ({
    async request() {
      spawned++;
      return { ok: true };
    },
    close() {},
  }));
  await expect(oauth.logout("openai-codex")).rejects.toThrow(
    "Could not disconnect",
  );
  expect(spawned).toBe(0);
});

test("concurrent logouts and starts never delete credentials or report logout success", async () => {
  let deletes = 0;
  const oauth = createHermesOAuth(async () => ({
    async request(path, method) {
      if (method === "DELETE") deletes++;
      if (path.endsWith("/start"))
        return {
          session_id: "session",
          user_code: "TEST-123",
          verification_url: "https://auth.openai.com/codex/device",
          expires_in: 60,
        };
      return { ok: true };
    },
    close() {},
  }));
  const results = await Promise.allSettled([
    oauth.logout("openai-codex"),
    oauth.start(),
    oauth.logout("openai-codex"),
    oauth.start(),
  ]);
  expect(results[0]?.status).toBe("rejected");
  expect(results[1]?.status).toBe("fulfilled");
  expect(results[2]?.status).toBe("rejected");
  expect(results[3]?.status).toBe("rejected");
  expect(deletes).toBe(0);
  await oauth.cancel();
});
