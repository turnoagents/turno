import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import {
  agents,
  channelMemberships,
  channels,
  projectMembers,
  projects,
  revokedAccess,
  users,
} from "../src/db/schema/core";
import { agentProfiles } from "../src/db/schema/coworker";
import { officeDocuments } from "../src/db/schema/office";
import {
  createOfficeStore,
  type OfficeActorContext,
} from "../src/office/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createOfficeStore(database);
const suite = randomUUID().slice(0, 8);

const alice: OfficeActorContext = {
  id: `s76-alice-${suite}`,
  name: "Alice",
  kind: "user",
};
const bob: OfficeActorContext = {
  id: `s76-bob-${suite}`,
  name: "Bob",
  kind: "user",
};
const revokedUserId = `s76-revoked-${suite}`;
const revokedEmail = `s76-revoked-${suite}@turno.test`;

const ownProjectId = `s76-proj-own-${suite}`;
const foreignProjectId = `s76-proj-foreign-${suite}`;
const ownChannelId = `s76-chan-own-${suite}`;
const foreignChannelId = `s76-chan-foreign-${suite}`;
const ownPrivateAgentId = `s76-agent-own-${suite}`;
const foreignPrivateAgentId = `s76-agent-foreign-${suite}`;

const createdDocumentIds: string[] = [];

beforeAll(async () => {
  await database.insert(users).values([
    { id: alice.id, email: `${alice.id}@turno.test`, name: alice.name },
    { id: bob.id, email: `${bob.id}@turno.test`, name: bob.name },
    { id: revokedUserId, email: revokedEmail, name: "Revoked" },
  ]);
  await database
    .insert(revokedAccess)
    .values({ email: revokedEmail, revokedBy: alice.id });

  await database.insert(projects).values([
    {
      id: ownProjectId,
      slug: `s76-own-${suite}`,
      name: "Projeto da Alice",
      ownerUserId: bob.id,
    },
    {
      id: foreignProjectId,
      slug: `s76-foreign-${suite}`,
      name: "Projeto de Outro",
      ownerUserId: bob.id,
    },
  ]);
  await database.insert(projectMembers).values({
    projectId: ownProjectId,
    userId: alice.id,
    role: "member",
  });

  await database.insert(channels).values([
    {
      id: ownChannelId,
      name: `s76-chan-own-${suite}`,
      description: "Sentinel 76",
    },
    {
      id: foreignChannelId,
      name: `s76-chan-foreign-${suite}`,
      description: "Sentinel 76",
    },
  ]);
  await database.insert(channelMemberships).values({
    channelId: ownChannelId,
    userId: alice.id,
    role: "member",
  });

  await database.insert(agents).values([
    {
      id: ownPrivateAgentId,
      name: "Agente Alice",
      type: "built_in",
      configuration: {},
    },
    {
      id: foreignPrivateAgentId,
      name: "Agente Bob",
      type: "built_in",
      configuration: {},
    },
  ]);
  await database.insert(agentProfiles).values([
    {
      agentId: ownPrivateAgentId,
      title: "Agent",
      roleDescription: "Test agent.",
      avatarSeed: ownPrivateAgentId,
      visibility: "private",
      ownerUserId: alice.id,
    },
    {
      agentId: foreignPrivateAgentId,
      title: "Agent",
      roleDescription: "Test agent.",
      avatarSeed: foreignPrivateAgentId,
      visibility: "private",
      ownerUserId: bob.id,
    },
  ]);
});

afterAll(async () => {
  if (createdDocumentIds.length > 0) {
    await database
      .delete(officeDocuments)
      .where(inArray(officeDocuments.id, createdDocumentIds));
  }
  await database
    .delete(agentProfiles)
    .where(
      inArray(agentProfiles.agentId, [
        ownPrivateAgentId,
        foreignPrivateAgentId,
      ]),
    );
  await database
    .delete(agents)
    .where(inArray(agents.id, [ownPrivateAgentId, foreignPrivateAgentId]));
  await database
    .delete(channels)
    .where(inArray(channels.id, [ownChannelId, foreignChannelId]));
  await database
    .delete(projects)
    .where(inArray(projects.id, [ownProjectId, foreignProjectId]));
  await database
    .delete(revokedAccess)
    .where(eq(revokedAccess.email, revokedEmail));
  await database
    .delete(users)
    .where(inArray(users.id, [alice.id, bob.id, revokedUserId]));
  await database.$client.close();
});

describe("Sentinel 76 P1 — PostgreSQL share boundary", () => {
  test("blocks sharing to projects, channels, revoked users, or private agents without access (404)", async () => {
    const doc = await store.openOrCreateFromFile({
      fileId: `s76-file-${suite}`,
      ownerId: alice.id,
      ownerName: alice.name,
      title: "Relatório",
      fileName: "relatorio.docx",
      kind: "docx",
      sizeBytes: 64,
      snapshot: {
        kind: "docx",
        title: "Relatório",
        html: "<p>Confidencial</p>",
        blocks: [{ id: "b1", type: "paragraph", text: "Confidencial" }],
        wordCount: 1,
      },
    });
    createdDocumentIds.push(doc.id);

    // Foreign project (exists in DB, Alice is not owner/member) -> 404
    await expect(
      store.upsertShare({
        documentId: doc.id,
        actor: alice,
        scopeType: "project",
        scopeId: foreignProjectId,
        scopeLabel: "Projeto Alheio",
        role: "view",
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    // Nonexistent project -> same 404 (no enumeration)
    await expect(
      store.upsertShare({
        documentId: doc.id,
        actor: alice,
        scopeType: "project",
        scopeId: `missing-proj-${suite}`,
        scopeLabel: "Inexistente",
        role: "view",
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    // Foreign channel -> 404
    await expect(
      store.upsertShare({
        documentId: doc.id,
        actor: alice,
        scopeType: "channel",
        scopeId: foreignChannelId,
        scopeLabel: "Canal Alheio",
        role: "view",
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    // Revoked user -> 404
    await expect(
      store.upsertShare({
        documentId: doc.id,
        actor: alice,
        scopeType: "person",
        scopeId: revokedUserId,
        scopeLabel: "Revogado",
        role: "view",
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    // Unknown user -> 404
    await expect(
      store.upsertShare({
        documentId: doc.id,
        actor: alice,
        scopeType: "person",
        scopeId: `unknown-user-${suite}`,
        scopeLabel: "Desconhecido",
        role: "view",
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    // Another user's private agent -> 404
    await expect(
      store.upsertShare({
        documentId: doc.id,
        actor: alice,
        scopeType: "person",
        scopeId: foreignPrivateAgentId,
        scopeLabel: "Agente Privado do Bob",
        role: "view",
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    // Allowed targets succeed
    const sProj = await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "project",
      scopeId: ownProjectId,
      scopeLabel: "Projeto da Alice",
      role: "comment",
    });
    expect(sProj.scopeId).toBe(ownProjectId);

    const sChan = await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "channel",
      scopeId: ownChannelId,
      scopeLabel: "Canal da Alice",
      role: "view",
    });
    expect(sChan.scopeId).toBe(ownChannelId);

    const sUser = await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "person",
      scopeId: bob.id,
      scopeLabel: "Bob",
      role: "view",
    });
    expect(sUser.scopeId).toBe(bob.id);

    const sAgent = await store.upsertShare({
      documentId: doc.id,
      actor: alice,
      scopeType: "person",
      scopeId: ownPrivateAgentId,
      scopeLabel: "Agente Alice",
      role: "edit",
    });
    expect(sAgent.scopeId).toBe(ownPrivateAgentId);
  });
});
