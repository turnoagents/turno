import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { ApprovalUndoFile } from "../src/approvals/types";
import { withApprovalContext } from "../src/approvals/types";
import { createApprovalUndoStore } from "../src/approvals/undo-store";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { createHostAccessBroker } from "../src/host-access/broker";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `undo-${randomUUID()}`;
const owner = `${prefix}-owner`;
const undos = createApprovalUndoStore(database);

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
});
afterAll(async () => {
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.close();
});

const context = {
  runId: `${prefix}-run`,
  threadId: `${prefix}-thread`,
  toolCallId: `${prefix}-call`,
  toolName: "host_run_command",
  args: {},
  messages: [],
  state: {},
  context: [],
  forwardedProps: {},
};

const files: ApprovalUndoFile[] = [
  {
    origin: `/tmp/${prefix}/notas.txt`,
    trashed: `/tmp/${prefix}/.Trash/notas.txt`,
  },
];

/** One broker, with the persistent store and a gate that allows the Auto simple rm. */
function broker() {
  return createHostAccessBroker(Date.now, {
    approvalGate: async () => undefined,
    commandPolicyDetail: async () => ({
      policy: "allow" as const,
      blockedBy: null,
      mode: "auto" as const,
    }),
    policyDecides: true,
    undoStore: undos,
  });
}

async function nextOperation(
  instance: ReturnType<typeof createHostAccessBroker>,
) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const operation = instance.nextDesktopOperation(owner)?.operations[0];
    if (operation) return operation;
    await Bun.sleep(1);
  }
  throw new Error("missing operation");
}

async function createUndo(instance: ReturnType<typeof createHostAccessBroker>) {
  instance.rememberGrant({
    id: `${prefix}-grant`,
    botId: `${prefix}-bot`,
    actorId: owner,
    displayName: "Project",
    revoked: false,
  });
  const call = withApprovalContext(context, () =>
    instance.callHost({
      kind: "run_command",
      botId: `${prefix}-bot`,
      actorId: owner,
      grantId: `${prefix}-grant`,
      command: "rm -rf notas.txt",
    }),
  );
  const operation = await nextOperation(instance);
  expect(operation.undoId).toBeString();
  instance.resolveDesktopOperation({
    operationId: operation.operationId,
    ok: true,
    result: {
      output: "Movido para a Lixeira: notas.txt",
      undoFiles: files,
    },
  });
  await expect(call).resolves.toBe("Movido para a Lixeira: notas.txt");
  const [undo] = await instance.listUndos(owner);
  if (!undo) throw new Error("missing undo");
  return undo.allowedWithUndo.undoId;
}

test("an undo survives a new broker instance, can be restored, and then leaves the list", async () => {
  const first = broker();
  const undoId = await createUndo(first);

  // A new process, same database: the row is the only memory left.
  const second = broker();
  // One poll marks this member's desktop connected; no operation is waiting yet.
  second.nextDesktopOperation(owner);
  const [listed] = await second.listUndos(owner);
  expect(listed).toMatchObject({
    behaviour: "allow",
    allowedWithUndo: { undoId, label: "notas.txt" },
    threadId: context.threadId,
    state: "available",
  });

  const running = second.undo(owner, undoId);
  const restore = await nextOperation(second);
  expect(restore).toMatchObject({ kind: "restore", undoId, undoFiles: files });
  second.resolveDesktopOperation({
    operationId: restore.operationId,
    ok: true,
    result: "Restaurado: notas.txt",
  });
  await expect(running).resolves.toEqual({ restored: true });

  // A second answer is refused, and a restored row is no longer offered (cleanup drops it).
  await expect(second.undo(owner, undoId)).rejects.toThrow("already put back");
  expect(await undos.get(owner, undoId)).toMatchObject({ state: "restored" });
  expect(await second.listUndos(owner)).toEqual([]);
  expect(await undos.get(owner, undoId)).toBeUndefined();
});

test("cleanup drops restored rows and rows older than seven days, and keeps a gone one", async () => {
  const now = Date.now();
  await undos.create({
    id: `${prefix}-old`,
    ownerUserId: owner,
    botId: `${prefix}-bot`,
    threadId: null,
    label: "velho.txt",
    files,
    state: "available",
    createdAt: new Date(now - 8 * 24 * 60 * 60 * 1000),
  });
  await undos.create({
    id: `${prefix}-restored`,
    ownerUserId: owner,
    botId: `${prefix}-bot`,
    threadId: null,
    label: "restaurado.txt",
    files,
    state: "restored",
    createdAt: new Date(now),
  });
  await undos.create({
    id: `${prefix}-gone`,
    ownerUserId: owner,
    botId: `${prefix}-bot`,
    threadId: null,
    label: "sumiu.txt",
    files,
    state: "gone",
    createdAt: new Date(now),
  });

  await undos.cleanup(owner);
  expect(await undos.get(owner, `${prefix}-old`)).toBeUndefined();
  expect(await undos.get(owner, `${prefix}-restored`)).toBeUndefined();
  expect(await undos.get(owner, `${prefix}-gone`)).toMatchObject({
    state: "gone",
  });
  expect(await undos.list(owner)).toContainEqual(
    expect.objectContaining({ id: `${prefix}-gone` }),
  );
});
