import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AgentProfileStore } from "../src/agents/profile-store";
import { createAgentRoutes } from "../src/agents/routes";
import type { AppVariables } from "../src/auth/guards";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
  "base64",
);

const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", {
    id: "user-1",
    email: "member@openbot.test",
    role: "user",
  });
  await next();
};

function appFor() {
  const store = {
    getAvatar: async () => ({
      mimeType: "image/png" as const,
      bytes: PNG,
      updatedAt: new Date("2026-12-03T10:00:00.000Z"),
    }),
  } as unknown as AgentProfileStore;
  const app = new Hono<{ Variables: AppVariables }>();
  app.route("/", createAgentRoutes(store, requireUser));
  return app;
}

describe("a Bot's avatar cache", () => {
  test("versioned is immutable, unversioned keeps 60 s, and If-None-Match gets 304", async () => {
    const app = appFor();
    const versioned = await app.request(
      "http://openbot.test/agent-1/avatar?v=1764756000000",
    );
    expect(versioned.status).toBe(200);
    expect(versioned.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable",
    );
    const etag = versioned.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(Buffer.from(await versioned.arrayBuffer())).toEqual(PNG);

    const plain = await app.request("http://openbot.test/agent-1/avatar");
    expect(plain.status).toBe(200);
    expect(plain.headers.get("cache-control")).toBe("private, max-age=60");
    expect(plain.headers.get("etag")).toBe(etag);

    const cached = await app.request("http://openbot.test/agent-1/avatar", {
      headers: { "if-none-match": etag ?? "" },
    });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe("");
    expect(cached.headers.get("cache-control")).toBe("private, max-age=60");

    const versionedCached = await app.request(
      "http://openbot.test/agent-1/avatar?v=1764756000000",
      { headers: { "if-none-match": `W/${etag ?? ""}` } },
    );
    expect(versionedCached.status).toBe(304);
    expect(versionedCached.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable",
    );
  });
});
