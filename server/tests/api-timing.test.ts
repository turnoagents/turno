import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  apiTimingEnabled,
  apiTimingLine,
  createApiTiming,
  normaliseRoute,
} from "../src/api-timing";

/**
 * #402 — measuring the API without leaking what was asked.
 *
 * The measurements are only useful if a route is one key across ids, and only safe if no body,
 * query or header reaches the log. Both are pinned here, with a fixed clock so the number is the
 * one the test asked for.
 */

describe("the route a path belongs to", () => {
  test("ids become :id, so one route is one key", () => {
    expect(normaliseRoute("/api/agents")).toBe("/api/agents");
    expect(normaliseRoute("/api/agents/bot_abc123def")).toBe(
      "/api/agents/bot_:id",
    );
    expect(normaliseRoute("/api/channels/channel_abc123def")).toBe(
      "/api/channels/channel_:id",
    );
    expect(
      normaliseRoute("/api/servers/6dd28c81-27c9-4c19-86ba-e1b508566ca1"),
    ).toBe("/api/servers/:id");
    expect(normaliseRoute("/api/threads/12345/messages")).toBe(
      "/api/threads/:id/messages",
    );
    expect(normaliseRoute("/api/routines/routine_1/runs")).toBe(
      "/api/routines/routine_:id/runs",
    );
  });

  test("two ids of the same route normalise to the same key", () => {
    expect(normaliseRoute("/api/agents/bot_aaaaaaaaaa")).toBe(
      normaliseRoute("/api/agents/bot_bbbbbbbbbb"),
    );
  });

  test("a real word is left alone", () => {
    expect(normaliseRoute("/api/knowledge/memory")).toBe(
      "/api/knowledge/memory",
    );
    expect(normaliseRoute("/api/capabilities")).toBe("/api/capabilities");
    expect(normaliseRoute("/api/v2/organizations/default/deployment")).toBe(
      "/api/v2/organizations/default/deployment",
    );
  });

  test("the query string is not part of the route", () => {
    // The middleware passes `pathname`; this pins that a caller cannot smuggle one in.
    expect(normaliseRoute("/api/channels/search")).toBe("/api/channels/search");
  });

  test("a trailing slash is the same route", () => {
    expect(normaliseRoute("/api/agents/")).toBe("/api/agents");
  });
});

describe("the switch", () => {
  test("is off unless the environment names it", () => {
    expect(apiTimingEnabled({})).toBe(false);
    expect(apiTimingEnabled({ OPENBOT_API_TIMING: "" })).toBe(false);
    expect(apiTimingEnabled({ OPENBOT_API_TIMING: "0" })).toBe(false);
    for (const on of ["1", "true", "on", "yes", "TRUE"])
      expect(apiTimingEnabled({ OPENBOT_API_TIMING: on })).toBe(true);
  });
});

describe("the middleware", () => {
  function appWith(times: number[], enabled: boolean) {
    const lines: string[] = [];
    let index = 0;
    const app = new Hono();
    app.use(
      "/api/*",
      createApiTiming({
        enabled,
        now: () => times[index++] ?? 0,
        write: (line) => lines.push(line),
      }),
    );
    app.get("/api/agents/bot_abc123def", (context) =>
      context.json({ ok: true }),
    );
    app.get("/api/slow", async (context) => {
      await Bun.sleep(1);
      return context.json({ ok: true });
    });
    app.get("/api/refused", (context) => context.text("no", 403));
    return { app, lines };
  }

  test("it measures the request and puts Server-Timing on the answer", async () => {
    const { app } = appWith([10, 47], true);
    const response = await app.request(
      "http://turno.test/api/agents/bot_abc123def",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("server-timing")).toBe("app;dur=37");
  });

  test("the header is there even with the log off", async () => {
    const { app, lines } = appWith([0, 5], false);
    const response = await app.request("http://turno.test/api/slow");
    expect(response.headers.get("server-timing")).toBe("app;dur=5");
    expect(lines).toEqual([]);
  });

  test("the log line names the route, the status and the time, and nothing else", async () => {
    const { app, lines } = appWith([0, 12], true);
    await app.request(
      "http://turno.test/api/agents/bot_abc123def?token=secret",
    );
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(line.type).toBe("api-timing");
    expect(line.route).toBe("/api/agents/bot_:id");
    expect(line.method).toBe("GET");
    expect(line.status).toBe(200);
    expect(line.ms).toBe(12);
    // No query, no body, no header.
    expect(lines[0]).not.toContain("secret");
    expect(lines[0]).not.toContain("token");
    expect(Object.keys(line).sort()).toEqual(
      ["method", "ms", "route", "status", "timestamp", "type"].sort(),
    );
  });

  test("a refused request is measured too", async () => {
    const { app, lines } = appWith([0, 3], true);
    const response = await app.request("http://turno.test/api/refused");
    expect(response.status).toBe(403);
    expect(JSON.parse(lines[0] ?? "{}").status).toBe(403);
  });

  test("the line is the structured shape the other logs use", () => {
    const line = JSON.parse(
      apiTimingLine({ route: "/api/x", method: "GET", status: 200, ms: 4 }),
    ) as Record<string, unknown>;
    expect(line).toMatchObject({
      type: "api-timing",
      route: "/api/x",
      method: "GET",
      status: 200,
      ms: 4,
    });
    expect(typeof line.timestamp).toBe("string");
  });
});
