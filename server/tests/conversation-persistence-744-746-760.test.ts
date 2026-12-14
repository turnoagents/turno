import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import {
  createFullAccessRequestService,
  createPostgresFullAccessRequestStore,
} from "../src/approvals/full-access-requests";
import { createConversationContextService } from "../src/conversation/context-state";
import { createDatabase } from "../src/db/client";
import {
  agents,
  approvalFullAccessRequests,
  attachments,
  channelAgents,
  channelMemberships,
  channels,
  conversationContextSettings,
  intelligenceChannelMappings,
  projectMembers,
  projects,
  users,
} from "../src/db/schema";
import { createConversationProjectService } from "../src/projects/conversation-project";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #744/#746/#760 — what survives a restart is what the next service instance reads from Postgres.
 * Each service here is built twice with the same database; the second instance has no memory of
 * the first.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const rawDatabase = {
  execute: ({ text, values }: { text: string; values: unknown[] }) =>
    database.$client.unsafe(text, values),
};
const suite = randomUUID().slice(0, 8);
const owner = `persist-${suite}`;
const thread = `persist-thread-${suite}`;
const channel = `persist-channel-${suite}`;
const project = `persist-project-${suite}`;
const agent = `persist-agent-${suite}`;

beforeAll(async () => {
  await database.insert(users).values({
    id: owner,
    email: `${owner}@example.test`,
    name: "Dona Persistente",
    emailVerified: false,
  });
  await database.insert(agents).values({
    id: agent,
    name: "Agente Persistente",
    type: "built_in",
    configuration: {},
  });
  await database.insert(projects).values({
    id: project,
    name: "Projeto Persistente",
    description: "Contexto de projeto",
    instructions: "Use SQL parametrizado sempre.",
    ownerUserId: owner,
  });
  await database.insert(projectMembers).values({
    projectId: project,
    userId: owner,
    role: "owner",
  });
  await database.insert(channels).values({
    id: channel,
    name: "Conversa persistente",
    description: "",
    mainOwnerUserId: owner,
  });
  await database
    .insert(channelAgents)
    .values({ channelId: channel, agentId: agent });
  await database.insert(channelMemberships).values({
    channelId: channel,
    userId: owner,
  });
  await database.insert(intelligenceChannelMappings).values({
    userId: owner,
    channelId: channel,
    threadId: thread,
  });
  await database.insert(attachments).values({
    id: randomUUID(),
    channelId: channel,
    uploadedBy: owner,
    name: "arquitetura.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1200,
    storage: "s3",
    storageKey: "projetos/arquitetura.pdf",
  });
});

afterAll(async () => {
  await database
    .delete(approvalFullAccessRequests)
    .where(eq(approvalFullAccessRequests.ownerUserId, owner));
  await database
    .delete(conversationContextSettings)
    .where(eq(conversationContextSettings.threadId, thread));
  await database.delete(attachments).where(eq(attachments.channelId, channel));
  await database
    .delete(channelAgents)
    .where(eq(channelAgents.channelId, channel));
  await database
    .delete(intelligenceChannelMappings)
    .where(eq(intelligenceChannelMappings.channelId, channel));
  await database
    .delete(channelMemberships)
    .where(eq(channelMemberships.channelId, channel));
  await database.delete(channels).where(eq(channels.id, channel));
  await database
    .delete(projectMembers)
    .where(eq(projectMembers.projectId, project));
  await database.delete(projects).where(eq(projects.id, project));
  await database.delete(agents).where(eq(agents.id, agent));
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.end({ timeout: 5 });
});

describe("conversation logic survives a restart", () => {
  test("pending/approved Full Access is still there in a new service instance", async () => {
    const store = createPostgresFullAccessRequestStore(rawDatabase);
    const first = createFullAccessRequestService({
      store,
      getModeCap: () => "full",
      getBaseMode: () => "manual",
    });
    const requested = await first.requestFullAccess({
      ownerUserId: owner,
      threadId: thread,
      channelId: channel,
      botId: agent,
      reason: "Preciso rodar fora da pasta.",
      blockedAction: "cargo build --release",
    });
    expect(requested.request.status).toBe("pending");

    const second = createFullAccessRequestService({
      store,
      getModeCap: () => "full",
      getBaseMode: () => "manual",
    });
    await second.hydrate();
    expect(
      second.isConversationFullAccessActive({
        ownerUserId: owner,
        threadId: thread,
        botId: agent,
      }),
    ).toBe(false);

    await first.decide({
      requestId: requested.request.id,
      decision: "allow",
      caller: { userId: owner },
    });
    const third = createFullAccessRequestService({
      store,
      getModeCap: () => "full",
      getBaseMode: () => "manual",
    });
    await third.hydrate();
    expect(
      third.isConversationFullAccessActive({
        ownerUserId: owner,
        threadId: thread,
        botId: agent,
      }),
    ).toBe(true);
    expect(
      third.effectiveModeFor({
        ownerUserId: owner,
        threadId: thread,
        botId: agent,
        baseMode: "manual",
        modeCap: "full",
      }),
    ).toBe("full");
  });

  test("the context limit and STATE.md are read back after restart", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "openbot-persist-760-"));
    const first = createConversationContextService({
      database: rawDatabase,
      workspaceRoot: workspace,
    });
    await first.setCustomLimit({
      threadId: thread,
      agentId: agent,
      customLimitTokens: 16_384,
    });
    await first.saveState({
      threadId: thread,
      botId: agent,
      sections: {
        objetivo: "Terminar a migração",
        decisoes: ["Usar Postgres"],
        falta: ["Rodar a suíte"],
        arquivosEmUso: ["server/src/app.ts"],
      },
    });

    const second = createConversationContextService({
      database: rawDatabase,
      workspaceRoot: workspace,
    });
    await second.hydrate();
    expect(second.getConversationLimit(thread)).toBe(16_384);
    expect(second.readState(thread, agent).markdown).toContain(
      "Terminar a migração",
    );
    expect(second.readState(thread, agent).markdown).toContain("Rodar a suíte");
  });

  test("a linked project is read by the next turn and carries paths, not content", async () => {
    const first = createConversationProjectService({ database: rawDatabase });
    const linked = await first.linkProject(
      { id: owner, role: "user" },
      { channelId: channel, projectId: project },
    );
    expect(linked.project.id).toBe(project);

    const second = createConversationProjectService({ database: rawDatabase });
    const context = await second.loadTurnContext(
      { id: owner, role: "user" },
      thread,
    );
    expect(context).not.toBeNull();
    expect(context?.formattedPromptBlock).toContain(
      "Use SQL parametrizado sempre.",
    );
    expect(context?.formattedPromptBlock).toContain("arquitetura.pdf");
    expect(context?.formattedPromptBlock).toContain("projetos/arquitetura.pdf");
    expect(context?.formattedPromptBlock).not.toContain("%PDF");
  });
});
