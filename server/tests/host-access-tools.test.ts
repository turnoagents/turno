import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { AuditEventInput } from "../src/audit";
import { createHostAccessBroker } from "../src/host-access/broker";
import {
  DENIED_ON_DESKTOP,
  hostAccessTools,
  nativeSandboxDenialHint,
} from "../src/host-access/tools";
import { REFUSAL_MARKER } from "../src/plugins/tools";

function auditRecorder() {
  const events: AuditEventInput[] = [];
  return {
    events,
    auditStore: {
      insert: async (event: AuditEventInput) => {
        events.push(event);
      },
    },
  };
}

describe("host access tools", () => {
  test("offer folder discovery so the model does not need copied grant ids", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });

    const tools = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
    });
    expect(tools.map((tool) => tool.name)).toEqual(["host_list_folders"]);
    expect(await tools[0]!.execute({})).toContain("Project");
    expect(await tools[0]!.execute({})).toContain("grant-1");
  });

  test("an absolute path inside an approved folder becomes its relative path", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      root: "/Users/me/Project",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const { auditStore, events } = auditRecorder();
    const tool = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
      auditStore,
    }).find((candidate) => candidate.name === "host_read_file");
    if (!tool) throw new Error("host_read_file was not offered");

    const answer = tool.execute({
      path: "/Users/me/Project/reports/august.csv",
    });
    await Promise.resolve();
    const lease = broker.nextDesktopOperation();
    expect(lease?.operations[0]).toMatchObject({
      kind: "read_file",
      grantId: "grant-1",
      relativePath: "reports/august.csv",
    });
    broker.resolveDesktopOperation({
      operationId: lease!.operations[0]!.operationId,
      ok: true,
      result: "august",
    });
    expect(await answer).toContain("august");
    // The trail names the folder and the relative file, never the person's absolute path.
    expect(events.at(-2) ?? events.at(-1)).toMatchObject({
      payload: {
        action: "host/read_file",
        folder: "Project",
        file: "reports/august.csv",
      },
    });
    expect(JSON.stringify(events)).not.toContain("/Users/me/Project");
  });

  test("an absolute path outside every approved folder is refused before the desktop", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      root: "/Users/me/Project",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const tool = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
    }).find((candidate) => candidate.name === "host_read_file");
    if (!tool) throw new Error("host_read_file was not offered");
    expect(await tool.execute({ path: "/etc/passwd" })).toStartWith(
      `${REFUSAL_MARKER} That path is outside`,
    );
    expect(broker.nextDesktopOperation()).toBeNull();
  });

  test("a command with an absolute working folder carries its relative path", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      root: "/Users/me/Project",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const tool = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
    }).find((candidate) => candidate.name === "host_run_command");
    if (!tool) throw new Error("host_run_command was not offered");
    const answer = tool.execute({
      path: "/Users/me/Project/reports",
      command: "git status",
    });
    await Promise.resolve();
    const lease = broker.nextDesktopOperation();
    expect(lease?.operations[0]).toMatchObject({
      kind: "run_command",
      grantId: "grant-1",
      relativePath: "reports",
      command: "git status",
    });
    broker.resolveDesktopOperation({
      operationId: lease!.operations[0]!.operationId,
      ok: true,
      result: "clean",
    });
    expect(await answer).toContain("clean");
  });

  test("an operation the desktop never answers ends with a sentence, not a hang (#576)", async () => {
    const broker = createHostAccessBroker(Date.now, {
      operationTtlMs: 25,
      desktopLeaseMs: 5_000,
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      root: "/Users/me/Project",
      revoked: false,
    });
    broker.nextDesktopOperation("user-a");
    const tool = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
    }).find((candidate) => candidate.name === "host_read_file");
    if (!tool) throw new Error("host_read_file was not offered");

    const answer = await tool.execute({ path: "reports/august.csv" });
    expect(answer).toStartWith(
      `${REFUSAL_MARKER} The native host approval expired`,
    );
  });

  test("a desktop that stops polling fails the operation with a sentence (#576)", async () => {
    const broker = createHostAccessBroker(Date.now, {
      operationTtlMs: 5_000,
      desktopLeaseMs: 20,
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      root: "/Users/me/Project",
      revoked: false,
    });
    broker.nextDesktopOperation("user-a");
    const tool = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
    }).find((candidate) => candidate.name === "host_read_file");
    if (!tool) throw new Error("host_read_file was not offered");

    const answer = await tool.execute({ path: "reports/august.csv" });
    expect(answer).toStartWith(
      `${REFUSAL_MARKER} The native host worker disconnected`,
    );
  });

  test("host_list_folders returns the real path when the desktop sent it", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      root: "/Users/me/Project",
      revoked: false,
    });
    const listing = await hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
    })[0]!.execute({});
    expect(JSON.parse(String(listing))).toEqual({
      connected: false,
      folders: [
        {
          grantId: "grant-1",
          displayName: "Project",
          path: "/Users/me/Project",
        },
      ],
    });
  });

  test("hides file and command operations while desktop is offline", () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });

    expect(
      hostAccessTools({ broker, botId: "bot-a", actorId: "user-a" }).map(
        (tool) => tool.name,
      ),
    ).toEqual(["host_list_folders"]);
  });

  test("server-side tools are bound to one selected Bot and actor once desktop is connected", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    broker.nextDesktopOperation();

    const tools = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
    });
    expect(tools.map((tool) => tool.name)).toEqual([
      "host_list_folders",
      "host_list_files",
      "host_read_file",
      "host_write_file",
      "host_run_command",
    ]);

    const answer = tools[1]!.execute({ grantId: "grant-1", path: "." });
    await Promise.resolve();
    const lease = broker.nextDesktopOperation();
    expect(lease?.operations[0]).toMatchObject({
      kind: "list_files",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      relativePath: ".",
    });
    broker.resolveDesktopOperation({
      operationId: lease!.operations[0]!.operationId,
      ok: true,
      result: { entries: [{ name: "notes.txt", kind: "file" }] },
    });
    expect(await answer).toContain("notes.txt");

    const otherBotTools = hostAccessTools({
      broker,
      botId: "bot-b",
      actorId: "user-a",
    });
    expect(otherBotTools.map((tool) => tool.name)).toEqual([
      "host_list_folders",
    ]);
    expect(await otherBotTools[0]!.execute({})).not.toContain("grant-1");
  });

  test("run commands carry working folder and writable intent to native and still require native approval", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const commandTool = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
    }).find((tool) => tool.name === "host_run_command")!;

    const answer = commandTool.execute({
      grantId: "grant-1",
      path: "scripts",
      command: "npm test",
      writable: true,
    });
    await Promise.resolve();
    const lease = broker.nextDesktopOperation();
    expect(lease?.operations[0]).toMatchObject({
      kind: "run_command",
      relativePath: "scripts",
      command: "npm test",
      writable: true,
    });
    broker.resolveDesktopOperation({
      operationId: lease!.operations[0]!.operationId,
      ok: true,
      result: { stdout: "ok" },
    });
    expect(await answer).toContain("ok");
  });

  test("host operations are recorded as a computer's actions, naming the file and never its content", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const { auditStore, events } = auditRecorder();
    const writeTool = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
      auditStore,
      initiator: { kind: "handoff", id: "run-1" },
    }).find((tool) => tool.name === "host_write_file")!;

    const answer = writeTool.execute({
      grantId: "grant-1",
      path: "secret.txt",
      content: "do not log",
    });
    let lease = broker.nextDesktopOperation();
    for (let index = 0; index < 5 && !lease; index++) {
      await Promise.resolve();
      lease = broker.nextDesktopOperation();
    }
    broker.resolveDesktopOperation({
      operationId: lease!.operations[0]!.operationId,
      ok: true,
      result: { written: true },
    });
    await answer;

    // One row, written as it went to the desktop; a success adds nothing to it.
    expect(events.map((event) => event.eventType)).toEqual([
      "computer.action_allowed",
    ]);
    expect(JSON.stringify(events)).not.toContain("do not log");
    expect(events[0]).toMatchObject({
      eventType: "computer.action_allowed",
      targetType: "host_access",
      targetId: "grant-1",
      actorUserId: "user-a",
      initiator: { kind: "handoff", id: "run-1" },
      payload: {
        action: "host/write_file",
        bot: "bot-a",
        grant: "grant-1",
        file: "secret.txt",
      },
    });
  });

  test("denied host operations are audited as refusals", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const { auditStore, events } = auditRecorder();
    const tool = hostAccessTools({
      broker,
      botId: "bot-b",
      actorId: "user-a",
      auditStore,
    }).find((candidate) => candidate.name === "host_read_file");

    expect(tool).toBeUndefined();
    const list = hostAccessTools({
      broker,
      botId: "bot-b",
      actorId: "user-a",
      auditStore,
    })[0]!;
    const text = await list.execute({});
    // The team edition: an admin chooses a Bot's folders, on Admin → Computers.
    const reason =
      "This Bot has no folders it can read right now. A folder stays allowed until the person or an admin removes it. An admin gives a Bot a folder with Choose folder in Admin → Computers.";
    expect(text).toBe(`${REFUSAL_MARKER} ${reason}`);
    expect(events.at(-1)).toMatchObject({
      eventType: "computer.action_refused",
      payload: { action: "host/list_folders", reason },
    });
  });
  /*
   * The desktop's Deny says "Declined in Turno." (or "Recusado no Turno." in Portuguese) where it
   * said "The local owner denied this operation.", which the person read about themselves. The
   * server reads both sentences to record the refusal as the person's own, so Activity says they
   * declined it; a sentence it did not know would have recorded an ordinary refusal.
   */
  test("a Deny on the desktop is recorded as the person declining, in the desktop's words", async () => {
    const source = readFileSync(
      new URL(
        "../../desktop/src-tauri/src/desktop_host_access.rs",
        import.meta.url,
      ),
      "utf8",
    );
    const declined = source.match(/const DECLINED_EN: &str = "([^"]+)";/)?.[1];
    const declinedPt = source.match(
      /const DECLINED_PT: &str = "([^"]+)";/,
    )?.[1];
    expect(declined).toBe("Declined in Turno.");
    expect(declinedPt).toBe("Recusado no Turno.");
    expect(DENIED_ON_DESKTOP.has(declined as string)).toBe(true);
    expect(DENIED_ON_DESKTOP.has(declinedPt as string)).toBe(true);

    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const { auditStore, events } = auditRecorder();
    const writeTool = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
      auditStore,
    }).find((tool) => tool.name === "host_write_file")!;
    const answer = writeTool.execute({
      grantId: "grant-1",
      path: "todo.txt",
      content: "pick up dry cleaning",
    });
    let lease = broker.nextDesktopOperation();
    for (let index = 0; index < 5 && !lease; index++) {
      await Promise.resolve();
      lease = broker.nextDesktopOperation();
    }
    broker.resolveDesktopOperation({
      operationId: lease!.operations[0]!.operationId,
      ok: false,
      error: declined as string,
    });

    expect(await answer).toBe(`Refused. ${declined}`);
    expect(events.at(-1)).toMatchObject({
      eventType: "computer.action_refused",
      payload: {
        action: "host/write_file",
        file: "todo.txt",
        refusal: "person_declined",
      },
    });
  });

  test("a destructive command carries its reason into the trail", async () => {
    const { auditStore, events } = auditRecorder();
    const broker = createHostAccessBroker(Date.now, {
      commandPolicy: async () => "allow",
      approvalGate: async () => ({ complete: async () => {} }),
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const tool = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
      auditStore,
    }).find((item) => item.name === "host_run_command")!;

    const command = "rm -rf /tmp/chain2 /tmp/ac /*/";
    const answer = tool.execute({ grantId: "grant-1", command });
    let lease = broker.nextDesktopOperation();
    for (let index = 0; index < 5 && !lease; index++) {
      await Promise.resolve();
      lease = broker.nextDesktopOperation();
    }
    broker.resolveDesktopOperation({
      operationId: lease!.operations[0]!.operationId,
      ok: true,
      result: { stdout: "" },
    });
    await answer;

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      eventType: "computer.action_allowed",
      payload: { action: "host/run_command", command },
    });
    const firstPayload = events[0]?.payload;
    expect(firstPayload).toBeDefined();
    if (!firstPayload) throw new Error("missing audit row");
    expect(
      (firstPayload as { destructiveReason?: string }).destructiveReason,
    ).toContain("fora da pasta");
  });

  test("a destructive command refused by never is audited with the reason", async () => {
    const { auditStore, events } = auditRecorder();
    const broker = createHostAccessBroker(Date.now, {
      commandPolicy: async () => "never",
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const tool = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
      auditStore,
    }).find((item) => item.name === "host_run_command")!;

    await tool.execute({ grantId: "grant-1", command: "rm -rf /*" });

    expect(events.at(-1)).toMatchObject({
      eventType: "computer.action_refused",
      payload: { action: "host/run_command", command: "rm -rf /*" },
    });
    const lastPayload = events.at(-1)?.payload;
    expect(lastPayload).toBeDefined();
    if (!lastPayload) throw new Error("missing audit row");
    expect(
      (lastPayload as { destructiveReason?: string }).destructiveReason,
    ).toContain("glob na raiz");
  });
  test("a native denial tells the model how to escalate, except in Full or after escalate", () => {
    expect(nativeSandboxDenialHint("zsh:1: operation not permitted")).toContain(
      "escalate",
    );
    expect(nativeSandboxDenialHint("Access is denied.")).toContain("escalate");
    expect(nativeSandboxDenialHint("Acesso negado.")).toContain("escalate");
    expect(nativeSandboxDenialHint("ok")).toBeNull();

    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      root: "/Users/me/Project",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const tool = hostAccessTools({
      broker,
      botId: "bot-a",
      actorId: "user-a",
      access: "workspace",
    }).find((item) => item.name === "host_run_command")!;
    const answer = tool.execute({
      grantId: "grant-1",
      command: "touch /etc/x",
    });
    return Promise.resolve()
      .then(() => broker.nextDesktopOperation())
      .then(async (lease) => {
        broker.resolveDesktopOperation({
          operationId: lease!.operations[0]!.operationId,
          ok: true,
          result: "zsh:1: operation not permitted",
        });
        expect(await answer).toContain("escalate");
        const full = hostAccessTools({
          broker,
          botId: "bot-a",
          actorId: "user-a",
          access: "full",
        }).find((item) => item.name === "host_run_command")!;
        const fullAnswer = full.execute({
          grantId: "grant-1",
          command: "touch /etc/x",
        });
        await Promise.resolve();
        const fullLease = broker.nextDesktopOperation();
        broker.resolveDesktopOperation({
          operationId: fullLease!.operations[0]!.operationId,
          ok: true,
          result: "Access is denied.",
        });
        expect(await fullAnswer).not.toContain("escalate");
      });
  });
});
