import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { backfillAttachmentMetadata } from "../scripts/backfill-attachment-metadata";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  agents,
  attachments,
  channelAgents,
  channelMemberships,
  channels,
  projects,
  users,
} from "../src/db/schema";
import { libraryFolders } from "../src/db/schema/library";
import { createLibraryRoutes } from "../src/library/routes";
import { TEST_POOL, testDatabaseUrlFrom } from "./support/database";

/*
 * The Library (#325).
 *
 * What it must get right is the pair the screen depends on: one card per content, and only the
 * conversations the person can see. The cases below arrange the same bytes in two conversations, a
 * staged file, a deleted conversation and an outsider's file, then ask the API what it sees.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const suite = randomUUID().slice(0, 8);

const hashOf = (text: string) =>
  createHash("sha256").update(Buffer.from(text)).digest("hex");

db("the Library", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: Hono<{ Variables: AppVariables }>;
  let personId = "";
  let outsiderId = "";
  let atlasId = "";
  let otherBotId = "";
  let projectId = "";
  let channelA = "";
  let channelB = "";
  let channelC = "";
  let deletedChannel = "";
  let sameHash = "";
  let otherHash = "";

  const asPerson: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: context.req.header("x-test-user") ?? personId,
      email: `${personId}@example.test`,
      role: "user",
    });
    await next();
  };

  beforeAll(async () => {
    database = createDatabase(testDatabaseUrlFrom(process.env), TEST_POOL);
    personId = `lib-person-${suite}`;
    outsiderId = `lib-outsider-${suite}`;
    atlasId = `lib-atlas-${suite}`;
    otherBotId = `lib-other-${suite}`;
    await database.insert(users).values([
      { id: personId, email: `${personId}@example.test`, name: "Ana" },
      { id: outsiderId, email: `${outsiderId}@example.test`, name: "Rui" },
    ]);
    await database.insert(agents).values([
      { id: atlasId, name: "Atlas", type: "built_in", configuration: {} },
      { id: otherBotId, name: "Other", type: "built_in", configuration: {} },
    ]);
    projectId = `lib-project-${suite}`;
    await database
      .insert(projects)
      .values({ id: projectId, name: "Legal", ownerUserId: personId });

    channelA = `lib-a-${suite}`;
    channelB = `lib-b-${suite}`;
    channelC = `lib-c-${suite}`;
    deletedChannel = `lib-deleted-${suite}`;
    await database.insert(channels).values([
      {
        id: channelA,
        name: "Contrato",
        description: "A",
        projectId,
      },
      { id: channelB, name: "Revisão", description: "B" },
      { id: channelC, name: "Outsider", description: "C" },
      {
        id: deletedChannel,
        name: "Deleted",
        description: "D",
        deletedAt: new Date(),
      },
    ]);
    await database.insert(channelMemberships).values([
      { channelId: channelA, userId: personId },
      { channelId: channelB, userId: personId },
      { channelId: channelC, userId: outsiderId },
      { channelId: deletedChannel, userId: personId },
    ]);
    await database.insert(channelAgents).values([
      { channelId: channelA, agentId: atlasId },
      { channelId: channelB, agentId: otherBotId },
    ]);

    sameHash = hashOf("same bytes");
    otherHash = hashOf("other bytes");
    await database.insert(attachments).values([
      {
        channelId: channelA,
        uploadedBy: personId,
        name: "contrato.pdf",
        mimeType: "application/pdf",
        sizeBytes: 10,
        bytes: Buffer.from("same bytes"),
        attachedAt: new Date("2026-11-01T10:00:00Z"),
        sha256: sameHash,
        kind: "pdf",
      },
      {
        channelId: channelB,
        uploadedBy: personId,
        name: "contrato-final.pdf",
        mimeType: "application/pdf",
        sizeBytes: 10,
        bytes: Buffer.from("same bytes"),
        attachedAt: new Date("2026-11-03T10:00:00Z"),
        deliveredAgentId: otherBotId,
        sha256: sameHash,
        kind: "pdf",
      },
      {
        channelId: channelA,
        uploadedBy: personId,
        name: "notas.md",
        mimeType: "text/markdown",
        sizeBytes: 11,
        bytes: Buffer.from("other bytes"),
        attachedAt: new Date("2026-11-02T10:00:00Z"),
        sha256: otherHash,
        kind: "markdown",
      },
      {
        channelId: channelA,
        uploadedBy: personId,
        name: "rascunho.txt",
        mimeType: "text/plain",
        sizeBytes: 7,
        bytes: Buffer.from("staged"),
        sha256: hashOf("staged"),
        kind: "code",
      },
      {
        channelId: deletedChannel,
        uploadedBy: personId,
        name: "apagado.pdf",
        mimeType: "application/pdf",
        sizeBytes: 10,
        bytes: Buffer.from("deleted"),
        attachedAt: new Date("2026-11-04T10:00:00Z"),
        sha256: hashOf("deleted"),
        kind: "pdf",
      },
      {
        channelId: channelC,
        uploadedBy: outsiderId,
        name: "de-fora.pdf",
        mimeType: "application/pdf",
        sizeBytes: 10,
        bytes: Buffer.from("outsider"),
        attachedAt: new Date("2026-11-05T10:00:00Z"),
        sha256: hashOf("outsider"),
        kind: "pdf",
      },
    ]);

    app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/library",
      createLibraryRoutes({ database, requireUser: asPerson }),
    );
  });

  afterAll(async () => {
    await database
      .delete(channels)
      .where(
        inArray(channels.id, [channelA, channelB, channelC, deletedChannel]),
      );
    await database
      .delete(users)
      .where(inArray(users.id, [personId, outsiderId]));
    await database
      .delete(agents)
      .where(inArray(agents.id, [atlasId, otherBotId]));
    await database.delete(projects).where(eq(projects.id, projectId));
    await database.$client.close();
  });

  const get = async (path: string, user = personId) => {
    const suffix = path === "/" ? "" : path.replace(/^\/\?/, "?");
    const response = await app.request(`/api/library${suffix}`, {
      headers: { "x-test-user": user },
    });
    const raw = await response.text();
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      body = { raw, status: response.status };
    }
    return { response, body };
  };

  test("dedupes the same bytes across conversations and hides staged, deleted and outsider files", async () => {
    const { response, body } = await get("/");
    expect(response.status).toBe(200);
    const files = body.files as Array<Record<string, unknown>>;
    expect(files).toHaveLength(2);
    const same = files.find((file) => file.name === "contrato-final.pdf");
    expect(same?.sourceCount).toBe(2);
    expect(same?.conversationCount).toBe(2);
    expect((same?.conversations as unknown[] | undefined)?.length).toBe(2);
    expect(files.map((file) => file.name)).not.toContain("rascunho.txt");
    expect(files.map((file) => file.name)).not.toContain("apagado.pdf");
    expect(files.map((file) => file.name)).not.toContain("de-fora.pdf");

    const outsider = await get("/", outsiderId);
    expect(
      (outsider.body.files as Array<{ name: string }>).map((file) => file.name),
    ).toEqual(["de-fora.pdf"]);
  });

  test("filters by name, agent, project and type without leaking the other conversation", async () => {
    const byName = await get("/?q=notas");
    expect(
      (byName.body.files as unknown[]).map(
        (file) => (file as { name: string }).name,
      ),
    ).toEqual(["notas.md"]);

    const byAgent = await get(`/?agentId=${atlasId}`);
    const files = byAgent.body.files as Array<Record<string, unknown>>;
    expect(files.map((file) => file.name).sort()).toEqual([
      "contrato.pdf",
      "notas.md",
    ]);
    const same = files.find((file) => file.name === "contrato.pdf");
    // The file is also in the other conversation, but that source does not carry this agent.
    expect(same?.sourceCount).toBe(1);
    expect(same?.conversationCount).toBe(1);

    const byProject = await get(`/?projectId=${projectId}`);
    expect(
      (byProject.body.files as Array<{ name: string }>)
        .map((file) => file.name)
        .sort(),
    ).toEqual(["contrato.pdf", "notas.md"]);

    const byType = await get("/?type=markdown");
    expect(
      (byType.body.files as Array<{ name: string }>).map((file) => file.name),
    ).toEqual(["notas.md"]);

    const bySender = await get("/?sender=agent");
    expect(
      (bySender.body.files as Array<{ name: string }>).map((file) => file.name),
    ).toEqual(["contrato-final.pdf"]);
    expect(
      (bySender.body.files as Array<{ sender: { kind: string } }>)[0]?.sender
        .kind,
    ).toBe("agent");

    const from = await get("/?from=2026-11-03T00:00:00.000Z");
    expect(
      (from.body.files as Array<{ name: string }>).map((file) => file.name),
    ).toEqual(["contrato-final.pdf"]);

    const to = await get("/?to=2026-11-02T23:59:59.999Z");
    expect(
      (to.body.files as Array<{ name: string }>)
        .map((file) => file.name)
        .sort(),
    ).toEqual(["contrato.pdf", "notas.md"]);
  });

  test("pages with a cursor and never repeats an item", async () => {
    const first = await get("/?limit=1");
    expect(first.response.status).toBe(200);
    expect((first.body.files as unknown[]).length).toBe(1);
    expect(typeof first.body.nextCursor).toBe("string");
    const second = await get(
      `/?limit=1&cursor=${encodeURIComponent(String(first.body.nextCursor))}`,
    );
    const firstId = (first.body.files as Array<{ id: string }>)[0]?.id;
    const secondId = (second.body.files as Array<{ id: string }>)[0]?.id;
    expect(second.response.status).toBe(200);
    expect(secondId).not.toBe(firstId);
    expect(second.body.nextCursor).toBeNull();
  });

  test("a detail lists only the sources the person can see", async () => {
    const { body } = await get(`/files/sha256:${sameHash}`);
    expect((body.sources as unknown[]).length).toBe(2);
    expect(
      (body.sources as Array<{ channelId: string }>)
        .map((source) => source.channelId)
        .sort(),
    ).toEqual([channelA, channelB].sort());
    expect(body.file).toBeTruthy();
  });

  test("an unbackfilled row stays one legacy item and cannot be filed yet", async () => {
    const id = randomUUID();
    await database.insert(attachments).values({
      id,
      channelId: channelA,
      uploadedBy: personId,
      name: "antigo.pdf",
      mimeType: "application/pdf",
      sizeBytes: 13,
      bytes: Buffer.from("%PDF-1.4 old"),
      attachedAt: new Date("2026-11-06T10:00:00Z"),
    });
    const detail = await get(`/files/legacy:${id}`);
    expect(detail.response.status).toBe(200);
    expect((detail.body.file as { id: string }).id).toBe(`legacy:${id}`);
    const move = await app.request(`/api/library/files/legacy:${id}/folder`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "x-test-user": personId,
      },
      body: JSON.stringify({ folderId: null }),
    });
    expect(move.status).toBe(409);
    expect((await move.json()) as unknown).toMatchObject({
      error: { code: "library.file_not_ready" },
    });
    await database.delete(attachments).where(eq(attachments.id, id));
  });

  test("creates, nests, moves and deletes folders; files return to the root", async () => {
    const root = await app.request("/api/library/folders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-test-user": personId,
      },
      body: JSON.stringify({ name: "Contratos" }),
    });
    expect(root.status).toBe(201);
    const rootFolder = (await root.json()) as { folder: { id: string } };

    const child = await app.request("/api/library/folders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-test-user": personId,
      },
      body: JSON.stringify({ name: "2027", parentId: rootFolder.folder.id }),
    });
    expect(child.status).toBe(201);
    const childFolder = (await child.json()) as { folder: { id: string } };
    const renamed = await app.request(
      `/api/library/folders/${childFolder.folder.id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-test-user": personId,
        },
        body: JSON.stringify({ name: "2027 final" }),
      },
    );
    expect(renamed.status).toBe(200);
    expect((await renamed.json()) as unknown).toMatchObject({
      folder: { name: "2027 final" },
    });

    const duplicate = await app.request("/api/library/folders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-test-user": personId,
      },
      body: JSON.stringify({ name: "contratos" }),
    });
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()) as unknown).toMatchObject({
      error: { code: "library.folder_name_taken" },
    });

    const cycle = await app.request(
      `/api/library/folders/${rootFolder.folder.id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-test-user": personId,
        },
        body: JSON.stringify({ parentId: childFolder.folder.id }),
      },
    );
    expect(cycle.status).toBe(409);
    expect((await cycle.json()) as unknown).toMatchObject({
      error: { code: "library.folder_cycle" },
    });

    const childId = childFolder.folder.id;
    const grandchild = await app.request("/api/library/folders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-test-user": personId,
      },
      body: JSON.stringify({ name: "Depth 3", parentId: childId }),
    });
    const grandchildId = (
      (await grandchild.json()) as { folder: { id: string } }
    ).folder.id;
    const greatGrandchild = await app.request("/api/library/folders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-test-user": personId,
      },
      body: JSON.stringify({ name: "Depth 4", parentId: grandchildId }),
    });
    expect(greatGrandchild.status).toBe(201);
    const tooDeep = await app.request("/api/library/folders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-test-user": personId,
      },
      body: JSON.stringify({
        name: "Depth 5",
        parentId: ((await greatGrandchild.json()) as { folder: { id: string } })
          .folder.id,
      }),
    });
    expect(tooDeep.status).toBe(409);
    expect((await tooDeep.json()) as unknown).toMatchObject({
      error: { code: "library.folder_depth" },
    });

    const move = await app.request(
      `/api/library/files/sha256:${sameHash}/folder`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-test-user": personId,
        },
        body: JSON.stringify({ folderId: rootFolder.folder.id }),
      },
    );
    expect(move.status).toBe(200);

    const listed = await app.request("/api/library/folders", {
      headers: { "x-test-user": personId },
    });
    const folders = (
      (await listed.json()) as {
        folders: Array<{ id: string; fileCount: number }>;
      }
    ).folders;
    expect(
      folders.find((folder) => folder.id === rootFolder.folder.id)?.fileCount,
    ).toBe(1);

    const inFolder = await get(`/?folderId=${rootFolder.folder.id}`);
    expect((inFolder.body.files as unknown[]).length).toBe(1);
    const rootOnly = await get("/?folderId=root");
    expect(
      (rootOnly.body.files as Array<{ name: string }>).map((file) => file.name),
    ).toEqual(["notas.md"]);

    const removed = await app.request(
      `/api/library/folders/${rootFolder.folder.id}`,
      {
        method: "DELETE",
        headers: { "x-test-user": personId },
      },
    );
    expect(removed.status).toBe(204);
    // The child went with the parent and the placement went with the child; the file is at the root.
    const after = await get("/?folderId=root");
    expect((after.body.files as Array<{ name: string }>).length).toBe(2);
    expect(
      (
        await database
          .select()
          .from(libraryFolders)
          .where(eq(libraryFolders.ownerUserId, personId))
      ).length,
    ).toBe(0);
  });

  test("the backfill fills only the two metadata columns and is idempotent", async () => {
    const id = randomUUID();
    await database.insert(attachments).values({
      id,
      channelId: channelA,
      uploadedBy: personId,
      name: "legado.pdf",
      mimeType: "application/pdf",
      sizeBytes: 13,
      bytes: Buffer.from("%PDF-1.4 old"),
      attachedAt: new Date("2026-11-06T10:00:00Z"),
    });
    const first = await backfillAttachmentMetadata(database, { batchSize: 1 });
    expect(first.updated).toBe(1);
    const [row] = await database
      .select({ sha256: attachments.sha256, kind: attachments.kind })
      .from(attachments)
      .where(eq(attachments.id, id));
    expect(row?.sha256).toBe(hashOf("%PDF-1.4 old"));
    expect(row?.kind).toBe("pdf");
    const second = await backfillAttachmentMetadata(database, { batchSize: 1 });
    expect(second.updated).toBe(0);
  });
});
