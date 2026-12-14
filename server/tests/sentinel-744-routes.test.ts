/**
 * Sentinel — HTTP-level attacks on the new conversation routes (#744/#746/#760).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createFullAccessRequestService } from "../src/approvals/full-access-requests";
import { createConversationContextService } from "../src/conversation/context-state";
import { createConversationLogicRoutes } from "../src/conversation/routes";

const owner = "route-owner";
const other = "route-other";
const thread = "route-thread";
const bot = "route-bot";

function setup() {
  const fullAccess = createFullAccessRequestService({
    getModeCap: () => "full",
    getBaseMode: () => "manual",
  });
  const root = mkdtempSync(join(tmpdir(), "sentinel-760-routes-"));
  const context = createConversationContextService({ workspaceRoot: root });
  const routes = createConversationLogicRoutes({
    fullAccess,
    context,
    authorizeThread: (t, actor) => t === thread && actor.id === owner,
  });
  return { fullAccess, context, root, routes };
}

async function createPending(routes: ReturnType<typeof setup>["routes"]) {
  const res = await routes.fetch(
    new Request("http://localhost/api/approvals/full-access/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        threadId: thread,
        channelId: "route-channel",
        botId: bot,
        reason: "Need to run the build.",
        blockedAction: "cargo build",
      }),
    }),
    { id: owner, role: "user" },
  );
  return (await res.json()) as { request: { id: string } };
}

describe("#744 routes — a bot or token cannot decide", () => {
  test("agent token, bot header, OAuth bearer and a different person are refused", async () => {
    const { routes } = setup();
    const { request } = await createPending(routes);
    const decide = (
      caller: Record<string, unknown>,
      headers: Record<string, string> = {},
    ) =>
      routes.fetch(
        new Request(
          `http://localhost/api/approvals/full-access/${request.id}/decision`,
          {
            method: "POST",
            headers: { "content-type": "application/json", ...headers },
            body: JSON.stringify({ decision: "allow" }),
          },
        ),
        caller as never,
      );
    expect(
      (
        await decide(
          { id: owner, role: "user" },
          { "x-openbot-agent-token": "t" },
        )
      ).status,
    ).toBe(403);
    expect(
      (await decide({ id: owner, role: "user" }, { "x-openbot-bot-id": bot }))
        .status,
    ).toBe(403);
    expect(
      (
        await decide(
          { id: owner, role: "user" },
          { authorization: "Bearer oba_live" },
        )
      ).status,
    ).toBe(403);
    expect((await decide({ id: other, role: "user" })).status).toBe(404);
    expect((await decide({ id: owner, role: "user" })).status).toBe(200);
  });

  test("a bot cannot end Full Access either", async () => {
    const { routes, fullAccess } = setup();
    const { request } = await createPending(routes);
    await fullAccess.decide({
      requestId: request.id,
      decision: "allow",
      caller: { userId: owner },
    });
    const res = await routes.fetch(
      new Request(
        `http://localhost/api/approvals/full-access/threads/${thread}/end`,
        {
          method: "POST",
          headers: {
            "x-openbot-agent-token": "t",
            "content-type": "application/json",
          },
          body: JSON.stringify({ botId: bot }),
        },
      ),
      { id: owner, role: "user" } as never,
    );
    expect(res.status).toBe(403);
  });
});

describe("#760 routes — any signed-in person can read and overwrite any thread state", () => {
  test("a second person writes another person's STATE.md", async () => {
    const { routes } = setup();
    const put = await routes.fetch(
      new Request(`http://localhost/api/conversations/${thread}/state`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          botId: bot,
          objetivo: "Objetivo plantado por outra pessoa",
          decisoes: ["D"],
          falta: ["F"],
          arquivosEmUso: ["A"],
        }),
      }),
      { id: other, role: "user" } as never,
    );
    expect(put.status).toBe(404);
    const read = await routes.fetch(
      new Request(
        `http://localhost/api/conversations/${thread}/state?botId=${bot}`,
      ),
      { id: owner, role: "user" } as never,
    );
    expect(read.status).toBe(200);
    const body = (await read.json()) as { state: { markdown: string } | null };
    expect(body.state).toBeNull();
  });

  test("a second person changes the context limit and compacts the conversation", async () => {
    const { routes } = setup();
    const limit = await routes.fetch(
      new Request(
        `http://localhost/api/conversations/${thread}/context-limit`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ customLimitTokens: 12_000 }),
        },
      ),
      { id: other, role: "user" } as never,
    );
    expect(limit.status).toBe(404);
    const compact = await routes.fetch(
      new Request(`http://localhost/api/conversations/${thread}/compact`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          botId: bot,
          messages: [
            { id: "m1", role: "user", content: "a".repeat(400) },
            { id: "m2", role: "assistant", content: "b".repeat(400) },
            { id: "m3", role: "user", content: "c".repeat(400) },
            { id: "m4", role: "assistant", content: "d".repeat(400) },
          ],
        }),
      }),
      { id: other, role: "user" } as never,
    );
    expect(compact.status).toBe(404);
  });

  test("an encoded threadId writes STATE.md outside the workspace", async () => {
    const { routes, root } = setup();
    const outside = `sentinel-route-escape-${Date.now()}`;
    const encoded = encodeURIComponent(`../../${outside}`);
    const res = await routes.fetch(
      new Request(`http://localhost/api/conversations/${encoded}/state`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          botId: "..",
          objetivo: "escaped through the route",
          decisoes: [],
          falta: [],
          arquivosEmUso: [],
        }),
      }),
      { id: other, role: "user" } as never,
    );
    expect(res.status).toBe(400);
    const escaped = join(dirname(root), outside, "STATE.md");
    expect(existsSync(escaped)).toBe(false);
  });
});
