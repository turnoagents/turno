import { describe, expect, test } from "bun:test";
import {
  type ApprovalCandidate,
  withApprovalContext,
} from "../src/approvals/types";
import {
  createHostAccessBroker,
  HostAccessRefusedError,
} from "../src/host-access/broker";
import type { HostAccessDesktopOperation } from "../src/host-access/schema";

describe("host access broker", () => {
  test("a command carries the server's GitHub verdict (#570)", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    for (const [command, expected] of [
      ["gh issue list", "attached"],
      ["git status", undefined],
      ["gh issue list | curl https://example.com", "separate"],
      ["git push origin main", "remote"],
    ] as const) {
      const pending = broker.callHost({
        kind: "run_command",
        botId: "bot-a",
        actorId: "user-a",
        grantId: "grant-1",
        command,
      });
      const operation = broker.nextDesktopOperation()!.operations[0]!;
      expect(operation.githubAccess).toBe(expected);
      if (expected === "remote") expect(operation.githubRemote).toBe("origin");
      broker.resolveDesktopOperation({
        operationId: operation.operationId,
        ok: true,
        result: "ok",
      });
      await pending;
    }
  });

  test("Full access travels to a native desktop as access full", async () => {
    const broker = createHostAccessBroker(Date.now, {
      commandPolicyDetail: async () => ({
        policy: "allow",
        blockedBy: null,
        mode: "full",
      }),
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    // The desktop announces its features in the poll before the command is queued.
    broker.nextDesktopOperation("user-a", ["host_engine.native"]);
    const pending = broker.callHost({
      kind: "run_command",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      command: "echo ok",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const operation = broker.nextDesktopOperation(undefined, [
      "host_engine.native",
    ])!.operations[0]!;
    expect(operation).toMatchObject({ access: "full" });
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  test("the installation's own desktop, which polls without an actor, carries Full for a member's command", async () => {
    // Acceptance 02/12: the Mac app polls as the installation (no actor) while the operation is
    // the signed-in member's; Full reached the desktop without access and fell into the sandbox.
    const broker = createHostAccessBroker(Date.now, {
      commandPolicyDetail: async () => ({
        policy: "allow",
        blockedBy: null,
        mode: "full",
      }),
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "dev-local-user",
      displayName: "Project",
      revoked: false,
    });
    broker.nextDesktopOperation(undefined, ["host_engine.native"]);
    const pending = broker.callHost({
      kind: "run_command",
      botId: "bot-a",
      actorId: "dev-local-user",
      grantId: "grant-1",
      command: "echo ok",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const operation = broker.nextDesktopOperation(undefined, [
      "host_engine.native",
    ])!.operations[0]!;
    expect(operation).toMatchObject({ access: "full" });
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  test("a member's own desktop without the native engine is not overruled by the installation's", async () => {
    const broker = createHostAccessBroker(Date.now, {
      commandPolicyDetail: async () => ({
        policy: "allow",
        blockedBy: null,
        mode: "full",
      }),
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    broker.nextDesktopOperation(undefined, ["host_engine.native"]);
    broker.nextDesktopOperation("user-a", []);
    const pending = broker.callHost({
      kind: "run_command",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      command: "echo ok",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const operation = broker.nextDesktopOperation("user-a", [])!.operations[0]!;
    expect(operation.access).toBeUndefined();
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  /*
   * ESCALATE IS A REQUEST, NOT A KEY (#645, advisor review). The model sets `escalate`; only the
   * server's own policy store, which always asks a person for it, may turn it into `access: full`.
   * A capped mode (agent Full, team Auto) never sends `full` by itself either.
   */
  async function accessFor(
    mode: "auto" | "manual" | "full",
    escalate: boolean,
    policyDecides: boolean,
  ) {
    const broker = createHostAccessBroker(Date.now, {
      commandPolicyDetail: async () => ({
        policy: "allow",
        blockedBy: null,
        mode,
      }),
      approvalGate: async () => undefined,
      policyDecides,
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    broker.nextDesktopOperation("user-a", ["host_engine.native"]);
    const pending = broker.callHost({
      kind: "run_command",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      command: "python3 x.py",
      ...(escalate ? { escalate: { reason: "Need it." } } : {}),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const operation = broker.nextDesktopOperation(undefined, [
      "host_engine.native",
    ])!.operations[0]!;
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
    return operation.access;
  }

  test("escalate without the server's policy store does not run outside the protection", async () => {
    expect(await accessFor("auto", true, false)).toBeUndefined();
    expect(await accessFor("manual", true, false)).toBeUndefined();
  });

  test("a mode capped below Full sends no full access", async () => {
    // commandPolicyDetail returns the capped mode: agent Full under a team cap of Auto is "auto".
    expect(await accessFor("auto", false, true)).toBeUndefined();
    expect(await accessFor("full", false, true)).toBe("full");
  });

  test("escalate past the server's policy store, which asked the person, runs as full", async () => {
    expect(await accessFor("auto", true, true)).toBe("full");
  });

  test("a folder grant request queues a native picker operation and stores only the returned opaque grant", async () => {
    const broker = createHostAccessBroker();

    const pending = broker.requestFolderGrant({
      botId: "bot-a",
      botName: "Research Bot",
      actorId: "user-a",
    });

    const lease = broker.nextDesktopOperation();
    expect(lease?.operations[0]).toMatchObject({
      kind: "choose_folder",
      botId: "bot-a",
      botName: "Research Bot",
      actorId: "user-a",
      writable: false,
    });

    broker.resolveDesktopOperation({
      operationId: lease!.operations[0]!.operationId,
      ok: true,
      grant: {
        grantId: "native-grant-1",
        displayName: "Project",
      },
    });

    await expect(pending).resolves.toEqual({
      id: "native-grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    expect(broker.statusFor("user-a").grants).toEqual([
      {
        id: "native-grant-1",
        botId: "bot-a",
        actorId: "user-a",
        displayName: "Project",
        revoked: false,
      },
    ]);
  });

  test("host operations are tied to the selected Bot and actor", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });

    await expect(
      broker.callHost({
        kind: "list_files",
        botId: "bot-b",
        actorId: "user-a",
        grantId: "grant-1",
        relativePath: ".",
      }),
    ).rejects.toBeInstanceOf(HostAccessRefusedError);
    await expect(
      broker.callHost({
        kind: "list_files",
        botId: "bot-a",
        actorId: "user-b",
        grantId: "grant-1",
        relativePath: ".",
      }),
    ).rejects.toBeInstanceOf(HostAccessRefusedError);
  });

  test("read-only folder grants still dispatch writes and commands for native per-operation confirmation", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });

    const write = broker.callHost({
      kind: "write_file",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      relativePath: "notes.txt",
      content: "draft",
    });
    const writeLease = broker.nextDesktopOperation();
    expect(writeLease?.operations[0]).toMatchObject({
      kind: "write_file",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      relativePath: "notes.txt",
      content: "draft",
    });
    broker.resolveDesktopOperation({
      operationId: writeLease!.operations[0]!.operationId,
      ok: true,
      result: { written: true },
    });
    await expect(write).resolves.toEqual({ written: true });

    const command = broker.callHost({
      kind: "run_command",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      command: "pwd",
    });
    const commandLease = broker.nextDesktopOperation();
    expect(commandLease?.operations[0]).toMatchObject({
      kind: "run_command",
      command: "pwd",
    });
    broker.resolveDesktopOperation({
      operationId: commandLease!.operations[0]!.operationId,
      ok: true,
      result: { stdout: "/workspace" },
    });
    await expect(command).resolves.toEqual({ stdout: "/workspace" });
  });

  test("revoking a grant rejects queued and inflight calls and queues native cancellation", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });

    const queued = broker.callHost({
      kind: "list_files",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      relativePath: ".",
    });
    const inflight = broker.callHost({
      kind: "read_file",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      relativePath: "notes.txt",
    });
    const lease = broker.nextDesktopOperation();
    expect(lease?.operations[0]).toMatchObject({
      kind: "list_files",
    } satisfies Partial<HostAccessDesktopOperation>);

    broker.revokeGrant("grant-1", "user-a");
    const rejected = await Promise.allSettled([queued, inflight]);
    expect(rejected.map((entry) => entry.status)).toEqual([
      "rejected",
      "rejected",
    ]);
    expect(
      rejected.map((entry) =>
        entry.status === "rejected" && entry.reason instanceof Error
          ? entry.reason.message
          : "",
      ),
    ).toEqual([
      "That folder grant was revoked before the operation finished.",
      "That folder grant was revoked before the operation finished.",
    ]);

    const firstCancel = broker.nextDesktopOperation()?.operations[0];
    const secondCancel = broker.nextDesktopOperation()?.operations[0];
    expect([firstCancel?.kind, secondCancel?.kind]).toEqual([
      "cancel",
      "cancel",
    ]);
    expect(broker.statusFor("user-a").grants[0]?.revoked).toBe(true);
  });

  test("stale or replayed desktop results cannot recreate grants or finish cancelled operations", async () => {
    const broker = createHostAccessBroker();
    const pending = broker.requestFolderGrant({
      botId: "bot-a",
      botName: "Bot A",
      actorId: "user-a",
    });
    const lease = broker.nextDesktopOperation();
    broker.resolveDesktopOperation({
      operationId: lease!.operations[0]!.operationId,
      ok: false,
      error: "cancelled",
    });
    await expect(pending).rejects.toThrow("cancelled");

    broker.resolveDesktopOperation({
      operationId: lease!.operations[0]!.operationId,
      ok: true,
      grant: { grantId: "grant-late", displayName: "Late" },
    });
    expect(broker.statusFor("user-a").grants).toEqual([]);
  });

  test("desktop lease expiry marks offline and rejects operations, but keeps the approved folder (#577)", async () => {
    let clock = 1_000;
    const broker = createHostAccessBroker(() => clock);
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    const running = broker.callHost({
      kind: "read_file",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      relativePath: "notes.txt",
    });
    expect(broker.nextDesktopOperation()?.operations[0]).toMatchObject({
      kind: "read_file",
    });
    expect(broker.statusFor("user-a").connected).toBe(true);

    clock += 15_001;
    expect(broker.statusFor("user-a").connected).toBe(false);
    const disconnected = await Promise.allSettled([running]);
    expect(disconnected[0]?.status).toBe("rejected");
    expect(
      disconnected[0]?.status === "rejected" &&
        disconnected[0].reason instanceof Error
        ? disconnected[0].reason.message
        : "",
    ).toContain("disconnected");
    // The session ended; the approval did not. A desktop that reopens is handed it back.
    expect(broker.statusFor("user-a").grants[0]?.revoked).toBe(false);
    expect(
      broker.restoreHeldGrants([
        {
          grantId: "grant-1",
          botId: "bot-a",
          actorId: "user-a",
          displayName: "Project",
        },
      ]),
    ).toEqual(["grant-1"]);
    expect(broker.nextDesktopOperation()?.operations[0]).toMatchObject({
      kind: "cancel",
      grantId: "grant-1",
    });
  });

  test("a cancel for one parallel operation carries its target and leaves the grant alone", async () => {
    const broker = createHostAccessBroker(Date.now, {
      desktopLeaseMs: 5,
      operationTtlMs: 1_000,
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    const pending = broker
      .callHost({
        kind: "read_file",
        botId: "bot-a",
        actorId: "user-a",
        grantId: "grant-1",
        relativePath: "notes.txt",
      })
      .catch((error: unknown) => error);
    const leased = broker.nextDesktopOperation()?.operations[0];
    expect(leased).toMatchObject({ kind: "read_file" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const cancel = broker.nextDesktopOperation()?.operations[0];
    expect(cancel).toMatchObject({
      kind: "cancel",
      grantId: "grant-1",
      targetOperationId: leased?.operationId,
    });
    expect(broker.statusFor("user-a").grants[0]?.revoked).toBe(false);
    expect(await pending).toBeInstanceOf(Error);
  });

  test("desktop lease expiry autonomously rejects inflight calls without another broker read", async () => {
    const broker = createHostAccessBroker(Date.now, {
      desktopLeaseMs: 10,
      operationTtlMs: 1_000,
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    const running = broker.callHost({
      kind: "read_file",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      relativePath: "notes.txt",
    });
    expect(broker.nextDesktopOperation()?.operations[0]).toMatchObject({
      kind: "read_file",
    });

    await expect(running).rejects.toThrow("disconnected");
    expect(broker.nextDesktopOperation()?.operations[0]).toMatchObject({
      kind: "cancel",
      grantId: "grant-1",
    });
  });

  /*
   * #562 item 1: the native sheet could stay open longer than the old two-minute broker window,
   * and then "Allow once" arrived after the operation was already failed. A person reading a
   * command, or away from the Mac, now has ten minutes — the same window the desktop keeps.
   */
  test("a native approval waits ten minutes by default", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    const pending = broker.callHost({
      kind: "run_command",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      command: "git status",
    });
    const operation = broker.nextDesktopOperation()!.operations[0]!;
    expect(operation.expiresAt! - Date.now()).toBeGreaterThan(9 * 60_000);
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  /*
   * #562 item 5: the desktop can only allow a write "in this conversation" if the server says
   * which conversation it is. It travels on the operation, next to the command policy.
   */
  test("the operation carries the conversation that asked", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    await withApprovalContext(
      {
        runId: "run-1",
        threadId: "thread-1",
        toolCallId: "call-1",
        toolName: "host_run_command",
        args: {},
        messages: [],
        state: {},
        context: [],
        forwardedProps: {},
      },
      async () => {
        const pending = broker.callHost({
          kind: "run_command",
          botId: "bot-a",
          actorId: "user-a",
          grantId: "grant-1",
          command: "git status",
          writable: false,
        });
        const operation = broker.nextDesktopOperation()!.operations[0]!;
        expect(operation.conversationId).toBe("thread-1");
        broker.resolveDesktopOperation({
          operationId: operation.operationId,
          ok: true,
          result: "ok",
        });
        await pending;
      },
    );
  });

  /* #562 item 5: a read-only command reaches the gate as a read, not a write. */
  test("a read-only command is a read for the approval gate", async () => {
    let effect: string | undefined;
    const broker = createHostAccessBroker(Date.now, {
      approvalGate: async (candidate) => {
        effect = candidate.effect;
        return { complete: async () => {} };
      },
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    /*
     * THE PROMISE IS HELD AND ANSWERED. Left unheld, the broker's 15 s desktop lease fired during a
     * later test file and rejected it as an unhandled rejection, failing an unrelated sign-in test
     * (seen on 29/11 with the full server suite).
     */
    const pending = broker.callHost({
      kind: "run_command",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      command: "git status",
      writable: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(effect).toBe("read");
    const operation = broker.nextDesktopOperation()!.operations[0]!;
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
  });

  /*
   * #562 item 5, the send breach: the agent marks `writable` itself. A `git push`, a gh write and
   * a POST must reach the desktop as a write even when marked read; a pure read stays read.
   */
  test("a send marked read is a write for approval, and a read stays read", async () => {
    const effects: string[] = [];
    const operations: HostAccessDesktopOperation[] = [];
    const broker = createHostAccessBroker(Date.now, {
      approvalGate: async (candidate) => {
        effects.push(candidate.effect);
        return { complete: async () => {} };
      },
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    const call = (command: string) =>
      broker.callHost({
        kind: "run_command",
        botId: "bot-a",
        actorId: "user-a",
        grantId: "grant-1",
        command,
        writable: false,
      });
    for (const command of [
      "git push",
      "gh issue list",
      "gh issue create --title x",
    ]) {
      const pending = call(command);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const operation = broker.nextDesktopOperation()!.operations[0]!;
      operations.push(operation);
      broker.resolveDesktopOperation({
        operationId: operation.operationId,
        ok: true,
        result: "ok",
      });
      await pending;
    }
    expect(
      operations.map((operation) => operation.writeIntent ?? false),
    ).toEqual([true, false, true]);
    expect(effects).toEqual(["write", "read", "write"]);
  });

  /*
   * #562 item 5: a git history command always asks and, once allowed, runs; a filesystem delete
   * keeps the Trash guard. The desktop needs the kind to know the difference.
   */
  test("a destructive git command carries its kind to the desktop", async () => {
    const broker = createHostAccessBroker(Date.now, {
      approvalGate: async () => ({ complete: async () => {} }),
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    const pending = broker.callHost({
      kind: "run_command",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      command: "git push --force",
      writable: true,
    });
    let lease = broker.nextDesktopOperation();
    for (let index = 0; index < 5 && !lease; index++) {
      await Promise.resolve();
      lease = broker.nextDesktopOperation();
    }
    const operation = lease!.operations[0]!;
    expect(operation.destructiveReason).toContain("Força");
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await pending;
    expect(operation.destructiveKind).toBe("git");
  });

  /*
   * #623: the broker defaulted a kindless verdict to "delete", so a `cd` to a released folder made
   * the card say "delete for good". A command that is not a delete must reach the desktop as
   * "run", and a real rm keeps its "delete".
   */
  test("a kindless verdict is run, not delete; a cd to an rm keeps delete", async () => {
    const broker = createHostAccessBroker(Date.now, {
      approvalGate: async () => ({ complete: async () => {} }),
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    const kindFor = async (command: string) => {
      const pending = broker.callHost({
        kind: "run_command",
        botId: "bot-a",
        actorId: "user-a",
        grantId: "grant-1",
        command,
        writable: true,
      });
      let lease = broker.nextDesktopOperation();
      for (let index = 0; index < 5 && !lease; index++) {
        await Promise.resolve();
        lease = broker.nextDesktopOperation();
      }
      const operation = lease!.operations[0]!;
      broker.resolveDesktopOperation({
        operationId: operation.operationId,
        ok: true,
        result: "ok",
      });
      await pending;
      return operation.destructiveKind;
    };
    expect(await kindFor("chmod -R 777 /")).toBe("run");
    expect(await kindFor("cd /fora && rm x")).toBe("run");
  });

  test("host approval operations expire autonomously and cannot execute stale native results", async () => {
    const broker = createHostAccessBroker(Date.now, {
      desktopLeaseMs: 1_000,
      operationTtlMs: 10,
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    const pending = broker.callHost({
      kind: "write_file",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      relativePath: "notes.txt",
      content: "draft",
    });
    const lease = broker.nextDesktopOperation();
    const operation = lease!.operations[0]!;
    expect(operation).toMatchObject({
      kind: "write_file",
      grantId: "grant-1",
    });
    expect(typeof operation.expiresAt).toBe("number");
    expect(operation.expiresAt! - Date.now()).toBeLessThanOrEqual(10);

    await expect(pending).rejects.toThrow("expired");
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: { written: true },
    });
    expect(broker.nextDesktopOperation()?.operations[0]).toMatchObject({
      kind: "cancel",
      grantId: "grant-1",
    });
  });

  test("Stop revokes all owner grants, cancels outstanding calls, and queues native stop", async () => {
    const broker = createHostAccessBroker();
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });
    const running = broker.callHost({
      kind: "read_file",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      relativePath: "notes.txt",
    });

    broker.stop("user-a");
    const stopped = await Promise.allSettled([running]);
    expect(stopped[0]?.status).toBe("rejected");
    expect(
      stopped[0]?.status === "rejected" && stopped[0].reason instanceof Error
        ? stopped[0].reason.message
        : "",
    ).toContain("stopped");
    expect(broker.statusFor("user-a").grants[0]?.revoked).toBe(true);
    expect(broker.nextDesktopOperation()?.operations[0]).toMatchObject({
      kind: "cancel",
    });
    expect(broker.nextDesktopOperation()?.operations[0]).toMatchObject({
      kind: "stop",
      actorId: "user-a",
    });
  });

  test("a cancel nobody collects does not stay pending for the life of the process", async () => {
    const broker = createHostAccessBroker(Date.now, {
      // Long enough that the lease is not what ends the operation, so this is the operation's
      // own timeout queuing the cancel.
      desktopLeaseMs: 60_000,
      operationTtlMs: 40,
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });

    const running = broker.callHost({
      kind: "read_file",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      relativePath: "notes.txt",
    });
    expect(broker.nextDesktopOperation()?.operations[0]).toMatchObject({
      kind: "read_file",
    });

    // It runs out its own time, which queues a cancel for the desktop that has to stop
    // working on it.
    await Promise.allSettled([running]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(broker.statusFor("user-a").pending).toHaveLength(1);
    expect(broker.statusFor("user-a").pending[0]?.kind).toBe("cancel");

    // That desktop never comes back for it. The cancel cannot outlive the chance to deliver
    // it: nothing else ever removes this entry, so `operations` grew by one per abandoned
    // operation and `statusFor` kept reporting it to the person as pending.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(broker.statusFor("user-a").pending).toEqual([]);
  }, 10_000);

  test("a stop nobody collects does not stay pending for the life of the process", async () => {
    const broker = createHostAccessBroker(Date.now, {
      // Long enough that the lease is not what ends the operation, so this is the operation's
      // own timeout giving up on the stop.
      desktopLeaseMs: 60_000,
      operationTtlMs: 40,
    });

    broker.stop("user-a");
    expect(broker.nextDesktopOperation()?.operations[0]).toMatchObject({
      kind: "stop",
      actorId: "user-a",
    });

    // That desktop never comes back for it. A stop is addressed to a worker that may never
    // answer, exactly as a cancel is, so it cannot outlive the chance to deliver it: nothing else
    // ever removed this entry, so `operations` grew by one per press of Stop and `statusFor` kept
    // reporting it to the person as pending.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(broker.statusFor("user-a").pending).toEqual([]);
  }, 10_000);

  test("a second Stop neither drops the queued stop nor rejects a promise nobody holds", async () => {
    const broker = createHostAccessBroker(Date.now, {
      desktopLeaseMs: 60_000,
      operationTtlMs: 1_000,
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      broker.stop("user-a");
      broker.stop("user-a");

      // Both stops are still queued for a desktop that has not collected either. The second must
      // not fail the first: a stop is the instruction that makes the desktop stop, so failing it
      // would withdraw the instruction the person just asked for.
      const pending = broker.statusFor("user-a").pending;
      expect(pending).toHaveLength(2);
      expect(pending.every((operation) => operation.kind === "stop")).toBe(
        true,
      );

      // And nothing rejects. The stop used to be built by `enqueue` and discarded with `void`, so
      // the promise behind it had no handler attached, and failing it rejected that promise into
      // the void -- which this process treats as fatal.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  }, 10_000);

  test("the granted root places an absolute cd inside it, so a move there is not outside (#637)", async () => {
    let seen: ApprovalCandidate | undefined;
    const broker = createHostAccessBroker(Date.now, {
      commandPolicy: async () => "allow",
      approvalGate: async (candidate) => {
        seen = candidate;
        return { complete: async () => {} };
      },
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      root: "/tmp/qa-637",
      revoked: false,
    });

    /*
     * #574 named the folder by its real absolute path. Without the root, the classifier judged the
     * move from a base it did not know and the card said "outside the working folder". With the
     * root, `cd` lands inside and the move is the same relative move it always was. An absolute
     * delete or move still asks; that is the table test in host-destructive.test.ts.
     */
    const call = broker.callHost({
      kind: "run_command",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      relativePath: ".",
      command: "cd /tmp/qa-637 && mv a.txt b.txt",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const operation = broker.nextDesktopOperation()!.operations[0]!;
    expect(operation).toMatchObject({ kind: "run_command" });
    expect(operation.destructiveReason).toBeUndefined();
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "ok",
    });
    await expect(call).resolves.toBe("ok");
    // Manual mode still asks about the command itself; it no longer calls it destructive.
    if (!seen) throw new Error("the command did not reach the approval gate");
    expect(seen.hostDestructiveReason).toBeUndefined();
  });

  test("a destructive command asks even when commands are allowed", async () => {
    let seen: ApprovalCandidate | undefined;
    let reason = "";
    const broker = createHostAccessBroker(Date.now, {
      commandPolicy: async () => "allow",
      approvalGate: async (candidate) => {
        seen = candidate;
        return { complete: async () => {} };
      },
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });

    const command = "rm -rf /tmp/a /*/";
    const call = broker.callHost(
      {
        kind: "run_command",
        botId: "bot-a",
        actorId: "user-a",
        grantId: "grant-1",
        command,
      },
      {
        onDestructive: (text) => {
          reason = text;
        },
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const lease = broker.nextDesktopOperation();
    const operation = lease!.operations[0]!;
    expect(operation).toMatchObject({ kind: "run_command", command });
    /*
     * O MOTIVO CHEGA AO COMPUTADOR DA PESSOA (#147). O desktop é quem apaga e quem tem Lixeira: sem
     * este campo ele recebe o comando igual a qualquer outro e não tem como mandar nada para a
     * Lixeira nem recusar com razão. O cartão de aprovação não basta.
     */
    expect(operation.destructiveReason).toContain("fora da pasta");
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: { stdout: "" },
    });
    await expect(call).resolves.toEqual({ stdout: "" });

    expect(seen?.hostDestructiveReason).toContain("fora da pasta");
    expect(seen?.hostGuard).toMatchObject({
      kind: "delete",
      severity: "danger",
      where: "/tmp/a",
      itemCount: null,
      command,
      blockedBy: null,
    });
    expect(seen?.target?.destructiveReason).toContain("fora da pasta");
    expect(seen?.effect).toBe("write");
    expect(reason).toContain("fora da pasta");
  });

  test("a gate that returns allow cannot dispatch a destructive command", async () => {
    const broker = createHostAccessBroker(Date.now, {
      commandPolicy: async () => "allow",
      approvalGate: async () => undefined,
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });

    await expect(
      broker.callHost({
        kind: "run_command",
        botId: "bot-a",
        actorId: "user-a",
        grantId: "grant-1",
        command: 'rm -rf "$X/"',
      }),
    ).rejects.toThrow("not approved");
    expect(broker.nextDesktopOperation()).toBeNull();
  });

  test("never refuses before the gate, and the reason reaches the audit hook", async () => {
    let gateCalls = 0;
    let reason = "";
    const broker = createHostAccessBroker(Date.now, {
      commandPolicy: async () => "never",
      approvalGate: async () => {
        gateCalls += 1;
        return { complete: async () => {} };
      },
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });

    await expect(
      broker.callHost(
        {
          kind: "run_command",
          botId: "bot-a",
          actorId: "user-a",
          grantId: "grant-1",
          command: "rm -rf /*",
        },
        {
          onDestructive: (text) => {
            reason = text;
          },
        },
      ),
    ).rejects.toThrow("never run");
    expect(gateCalls).toBe(0);
    expect(reason).toContain("glob na raiz");
  });

  test("a destructive command blocked by never records the blocked item", async () => {
    let captured:
      | {
          blockedBy: string;
          blockedReason: string;
          hostGuard: { blockedBy: string; blockedReason?: string };
        }
      | undefined;
    const broker = createHostAccessBroker(Date.now, {
      commandPolicy: async () => "never",
      commandPolicyDetail: async () => ({
        policy: "never",
        blockedBy: "company",
      }),
      onBlocked: async (input) => {
        captured = input;
      },
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });

    await expect(
      broker.callHost({
        kind: "run_command",
        botId: "bot-a",
        actorId: "user-a",
        grantId: "grant-1",
        command: "rm -rf /Applications",
      }),
    ).rejects.toThrow("never run");
    expect(captured?.blockedBy).toBe("company");
    expect(captured?.blockedReason).toContain("empresa");
    expect(captured?.hostGuard).toMatchObject({
      blockedBy: "company",
      blockedReason: captured?.blockedReason,
    });
    expect(broker.nextDesktopOperation()).toBeNull();
  });

  test("a remove inside the workspace asks and is refused without approval (#600)", async () => {
    let gateCalls = 0;
    const broker = createHostAccessBroker(Date.now, {
      commandPolicy: async () => "allow",
      approvalGate: async () => {
        gateCalls += 1;
        return undefined;
      },
    });
    broker.rememberGrant({
      id: "grant-1",
      botId: "bot-a",
      actorId: "user-a",
      displayName: "Project",
      revoked: false,
    });

    const call = broker.callHost({
      kind: "run_command",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      command: "rm -rf ./build",
    });
    await expect(call).rejects.toThrow(
      "That destructive command was not approved, so it will not run.",
    );
    expect(gateCalls).toBe(1);
  });
});
