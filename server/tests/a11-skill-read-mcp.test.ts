import { expect, test } from "bun:test";
import { mintRunAssertion } from "../src/agents/callback-token";
import { createPlatformMcp } from "../src/mcp/platform";
import type { SkillRecord } from "../src/plugins/plugin-store/model";
import { skillReadTools } from "../src/plugins/skill-read-tools";

test("MCP skill reads use the signed actor, never a model-supplied owner", async () => {
  const key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
  const seen: unknown[] = [];
  const skill: SkillRecord = {
    id: "mine",
    slug: "mine",
    title: "Mine",
    summary: "",
    instructions: "My instructions",
    readable: true,
    origin: "yours",
    installedBy: null,
    ownerUserId: "owner",
    grantedTo: [],
    tools: [],
  };
  const store = {
    async listSkills(actor: unknown) {
      seen.push(actor);
      return [skill];
    },
  };
  const database = {
    select: () => ({ from: () => ({ where: async () => [] }) }),
  };
  const handler = await createPlatformMcp({
    token: "token",
    encryptionKey: key,
    verticals: { catalog: () => [], toolsFor: () => [] } as never,
    approvals: {} as never,
    apps: {
      database: database as never,
      toolsFor: async () => [],
      call: async () => ({ text: "", isError: true }),
      builtinCatalog: async () => skillReadTools({ store, actorId: "" }),
      builtinFor: async (_botId, actorId) => skillReadTools({ store, actorId }),
    },
  });
  const signed = mintRunAssertion(
    {
      actorId: "owner",
      botId: "bot",
      threadId: "thread",
      runId: "run",
      depth: 0,
    },
    key,
  );
  const response = await handler.handle(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer token",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "skills_read",
          arguments: { slug: "mine" },
          _meta: { openbotRun: signed },
        },
      }),
    }),
  );
  const body = (await response.json()) as {
    result: { content: Array<{ text: string }> };
  };
  expect(JSON.parse(body.result.content[0]!.text).instructions).toBe(
    "My instructions",
  );
  expect(seen).toEqual([{ id: "owner", isAdmin: false }]);
});
