import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { mintRunAssertion } from "../src/agents/callback-token";
import { resumeMcpApproval } from "../src/approvals/mcp-resume";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { parseApprovalContinuation } from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import { skills, users, workItems } from "../src/db/schema";
import { createPlatformMcp } from "../src/mcp/platform";
import { skillProposeTool } from "../src/plugins/skill-propose-tool";
import { skillReadTools } from "../src/plugins/skill-read-tools";
import { createPluginStore } from "../src/plugins/store";
import { createVerticals } from "../src/verticals";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const TOKEN = "a11-test-token";

db("skill proposals through MCP and approval", () => {
  const owner = `a11-${randomUUID()}`;
  const bot = `a11-bot-${randomUUID()}`;
  const slug = `skill-${randomUUID().slice(0, 8)}`;
  let database: ReturnType<typeof createDatabase>;
  let store: ReturnType<typeof createPluginStore>;
  let approvals: ReturnType<typeof createApprovalService>;
  let handler: Awaited<ReturnType<typeof createPlatformMcp>>;
  let audit: ReturnType<typeof createAuditStore>;
  const tools = (actorId: string, botId: string) => [
    ...skillReadTools({ store, actorId }),
    skillProposeTool({
      store,
      auditStore: audit,
      database,
      actorId,
      botId,
      gate: approvals.gate,
      // These cases are the approval path itself (`SKILL-AUTO`): a revision asks, as before.
      reviseRequiresApproval: true,
    }),
  ];
  beforeAll(async () => {
    database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
    audit = createAuditStore(database);
    approvals = createApprovalService(createApprovalStore(database));
    store = createPluginStore({
      database,
      deploymentId: owner,
      auditStore: audit,
      credentials: {} as never,
      encryptionKey: KEY,
      policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      brokerProvider: "composio",
      approvalGate: approvals.gate,
    });
    await database
      .insert(users)
      .values({ id: owner, email: `${owner}@example.test` });
    handler = await createPlatformMcp({
      token: TOKEN,
      encryptionKey: KEY,
      verticals: createVerticals({
        database,
        packageDirectory: `${import.meta.dir}/../../examples/revenda`,
      }),
      approvals,
      approvalWaitMs: 0,
      apps: {
        database,
        toolsFor: async () => [],
        call: async () => ({ text: "", isError: true }),
        builtinCatalog: async () => tools("", ""),
        builtinFor: async (agentId, actorId) => tools(actorId, agentId),
      },
    });
  });
  afterAll(async () => {
    const requests = await approvals.store.list(owner);
    if (requests.length)
      await database.delete(workItems).where(
        and(
          eq(workItems.kind, "approval.resume"),
          inArray(
            workItems.key,
            requests.map((item) => item.id),
          ),
        ),
      );
    await database.delete(skills).where(eq(skills.ownerUserId, owner));
    await database.delete(users).where(eq(users.id, owner));
    await database.$client.close();
  });
  async function call(name: string, args: Record<string, unknown>) {
    const signed = mintRunAssertion(
      {
        actorId: owner,
        botId: bot,
        threadId: "conversation",
        runId: randomUUID(),
        depth: 0,
      },
      KEY,
    );
    const response = await handler.handle(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args, _meta: { openbotRun: signed } },
        }),
      }),
    );
    return (await response.json()) as {
      result: {
        structuredContent: {
          status: string;
          approvalId?: string;
          result: unknown;
        };
      };
    };
  }
  async function resume(id: string) {
    await approvals.decide(owner, id, "allow_once");
    await resumeMcpApproval(approvals, owner, id, async (action) => {
      const tool = skillProposeTool({
        store,
        auditStore: audit,
        database,
        actorId: action.actorId,
        botId: action.botId,
        gate: approvals.gate,
        // The person already approved this one; asking again would open a second card.
        reviseRequiresApproval: false,
      });
      const answer = await tool.execute(
        parseApprovalContinuation(action.continuation).args,
      );
      if (answer.startsWith("Refused.")) throw new Error(answer);
      return answer;
    });
  }
  test("new and revised skills stay inactive until the person approves", async () => {
    const proposal = await call("skills_propose", {
      slug,
      title: "First",
      summary: "Summary",
      instructions: "Original directions",
    });
    expect(proposal.result.structuredContent.status).toBe("approval_pending");
    const pendingList = await call("skills_list", {});
    expect(
      (
        pendingList.result.structuredContent.result as Array<{ slug: string }>
      ).some((item) => item.slug === slug),
    ).toBe(false);
    expect(
      (await store.listSkills({ id: owner, isAdmin: false })).some(
        (item) => item.slug === slug,
      ),
    ).toBe(false);
    await resume(proposal.result.structuredContent.approvalId!);
    const read = await call("skills_read", { slug });
    const first = read.result.structuredContent.result as {
      version: string;
      instructions: string;
    };
    expect(first.instructions).toBe("Original directions");
    const revision = await call("skills_propose", {
      slug,
      title: "Second",
      summary: "Summary",
      instructions: "Revised directions",
      baseVersion: first.version,
    });
    expect(revision.result.structuredContent.status).toBe("approval_pending");
    expect(
      (await store.listSkills({ id: owner, isAdmin: false })).find(
        (item) => item.slug === slug,
      )?.instructions,
    ).toBe("Original directions");
    await resume(revision.result.structuredContent.approvalId!);
    expect(
      (await store.listSkills({ id: owner, isAdmin: false })).find(
        (item) => item.slug === slug,
      )?.instructions,
    ).toBe("Revised directions");
  });
  test("an approval cannot overwrite a revision made after the proposal", async () => {
    const raceSlug = `race-${randomUUID().slice(0, 8)}`;
    await store.installSkill({
      slug: raceSlug,
      title: "Original",
      summary: "Summary",
      instructions: "Original directions",
      ownerUserId: owner,
      by: owner,
    });
    const read = await call("skills_read", { slug: raceSlug });
    const version = (
      read.result.structuredContent.result as { version: string }
    ).version;
    const proposal = await call("skills_propose", {
      slug: raceSlug,
      title: "Stale",
      summary: "Summary",
      instructions: "Stale directions",
      baseVersion: version,
    });
    expect(proposal.result.structuredContent.status).toBe("approval_pending");
    await store.installSkill({
      slug: raceSlug,
      title: "Person's edit",
      summary: "Summary",
      instructions: "Person's directions",
      ownerUserId: owner,
      by: owner,
    });
    await resume(proposal.result.structuredContent.approvalId!);
    expect(
      (await store.listSkills({ id: owner, isAdmin: false })).find(
        (item) => item.slug === raceSlug,
      )?.instructions,
    ).toBe("Person's directions");
    await expect(
      store.installSkill({
        slug: raceSlug,
        title: "Late",
        summary: "Summary",
        instructions: "Late write",
        ownerUserId: owner,
        by: owner,
        expected: {
          kind: "revision",
          ownerUserId: owner,
          title: "Original",
          summary: "Summary",
          instructions: "Original directions",
        },
      }),
    ).rejects.toThrow("changed since");
    expect(
      (await store.listSkills({ id: owner, isAdmin: false })).find(
        (item) => item.slug === raceSlug,
      )?.instructions,
    ).toBe("Person's directions");
  });
});
