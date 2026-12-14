import { expect, test } from "bun:test";
import { z } from "zod";
import { mintRunAssertion } from "../src/agents/callback-token";
import { createPlatformMcp } from "../src/mcp/platform";

/*
 * ONE OTHER TOOL, ALWAYS. `tools/list` only exists when the catalog is not empty — with nothing to
 * list the SDK answers "Method not found" — so the case that switches `render_ui` off needs a tool
 * that is not it. The question here is what the door offers, and one honest neighbour makes the
 * answer mean something.
 */
const neighbour = {
  name: "skills_list",
  ref: "skills/skills_list",
  description: "List the skills visible to this person.",
  parameters: z.object({}).strict(),
  reads: true,
  async execute() {
    return "[]";
  },
};

const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

/**
 * A2UI (#110, #764): the deployment's one switch has three doors, and offers both `render_ui` and
 * `read_ui_guide` when generative UI is enabled.
 */

async function createDoor(generativeUi?: boolean) {
  return createPlatformMcp({
    token: "token",
    encryptionKey: ENCRYPTION_KEY,
    verticals: {
      catalog: () => [neighbour],
      toolsFor: () => [neighbour],
    } as never,
    approvals: {} as never,
    ...(generativeUi === undefined ? {} : { generativeUi }),
  });
}

async function listed(generativeUi?: boolean): Promise<string[]> {
  const handler = await createDoor(generativeUi);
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
        method: "tools/list",
        params: {},
      }),
    }),
  );
  const body = (await response.json()) as {
    result: { tools: Array<{ name: string }> };
  };
  return body.result.tools.map((tool) => tool.name);
}

test("a deployment that draws interfaces offers render_ui and read_ui_guide on the MCP door", async () => {
  expect(await listed()).toEqual(
    expect.arrayContaining(["render_ui", "read_ui_guide"]),
  );
  expect(await listed(true)).toEqual(
    expect.arrayContaining(["render_ui", "read_ui_guide"]),
  );
});

test("with generativeUi off, neither render_ui nor read_ui_guide is in the catalog", async () => {
  const tools = await listed(false);
  expect(tools).not.toContain("render_ui");
  expect(tools).not.toContain("read_ui_guide");
});

test("calling read_ui_guide on the Platform MCP door returns the A2UI guide", async () => {
  const handler = await createDoor(true);
  const openbotRun = mintRunAssertion(
    {
      botId: "bot-1",
      actorId: "user-1",
      runId: "run-1",
      threadId: "thread-1",
    },
    ENCRYPTION_KEY,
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
        id: 2,
        method: "tools/call",
        params: {
          name: "read_ui_guide",
          arguments: { components: ["Table"] },
          _meta: { openbotRun },
        },
      }),
    }),
  );
  const body = (await response.json()) as {
    result: { content: Array<{ type: string; text: string }> };
  };
  const guide = body.result.content[0]?.text ?? "";
  expect(guide).toContain("# Generative UI (A2UI)");
  expect(guide).toContain("### Table");
  expect(guide).not.toContain("### Accordion");
});
