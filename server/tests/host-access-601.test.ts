import { describe, expect, test } from "bun:test";
import { APPROVAL_LOST_ON_RESTART } from "@openbot/shared/approval-outcomes";
import {
  createHostAccessBroker,
  HostAccessRefusedError,
} from "../src/host-access/broker";

/**
 * A DESKTOP THAT REOPENED ENDS THE BOX IT TOOK WITH IT (#601).
 *
 * Found in the beta.13 QA: a command was waiting for the native approval when the app restarted.
 * The box went with the app; the run stayed "Working…" here, holding the thread, and the person's
 * next message queued behind a turn that could never finish. Only the operation's ten minutes (or a
 * server restart) ended it. These tests hold the two halves: an operation from a desktop session
 * that is gone ends at once with the sentence a person can act on, and one this desktop is really
 * holding is left alone.
 */

function clockFrom(start = 1_000_000) {
  let at = start;
  return {
    now: () => at,
    tick: (by = 1) => {
      at += by;
    },
  };
}

function grantFor(
  broker: ReturnType<typeof createHostAccessBroker>,
  grantId = "grant-1",
  actorId = "user-a",
  botId = "bot-a",
) {
  broker.rememberGrant({
    id: grantId,
    botId,
    actorId,
    displayName: "Project",
    root: "/Users/me/Project",
    revoked: false,
  });
}

describe("a desktop that reopened (#601)", () => {
  test("ends the operation whose native box went with it, and the run reads why", async () => {
    const clock = clockFrom();
    const broker = createHostAccessBroker(clock.now);
    grantFor(broker);

    const pending = broker.callHost({
      kind: "run_command",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      command: "echo ok > notes.txt",
      writable: true,
    });
    // The desktop that is up now took the operation and showed its box.
    const leased = broker.nextDesktopOperation()!.operations[0]!;
    expect(leased.kind).toBe("run_command");
    clock.tick(5_000);

    // The app restarts while the box is up: the new process reports a later start.
    const ended = broker.openedDesktop({
      startedAt: clock.now() + 1,
      grantIds: ["grant-1"],
    });

    expect(ended).toBe(1);
    await expect(pending).rejects.toBeInstanceOf(HostAccessRefusedError);
    await pending.catch((error: Error) => {
      expect(error.message).toBe(APPROVAL_LOST_ON_RESTART);
    });
    // Nothing is left waiting: the next poll has no command to hand back, and the card is gone.
    expect(
      broker
        .statusFor("user-a")
        .pending.filter((pending) => pending.kind !== "cancel"),
    ).toEqual([]);
  });

  test("leaves alone what this desktop asked for after it started", async () => {
    const clock = clockFrom();
    const broker = createHostAccessBroker(clock.now);
    grantFor(broker);
    clock.tick(10_000);

    const pending = broker.callHost({
      kind: "read_file",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-1",
      relativePath: "notes.txt",
    });
    const operation = broker.nextDesktopOperation()!.operations[0]!;

    // The report about a reopening that came first: this operation is newer than that process.
    expect(
      broker.openedDesktop({
        startedAt: clock.now() - 1,
        grantIds: ["grant-1"],
      }),
    ).toBe(0);

    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "hello",
    });
    await expect(pending).resolves.toBe("hello");
  });

  test("a member's desktop ends only that member's operations, on the folders it holds", async () => {
    const clock = clockFrom();
    const broker = createHostAccessBroker(clock.now);
    grantFor(broker, "grant-a", "user-a");
    grantFor(broker, "grant-b", "user-b", "bot-b");

    const mine = broker.callHost({
      kind: "read_file",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-a",
      relativePath: "notes.txt",
    });
    const theirs = broker.callHost({
      kind: "read_file",
      botId: "bot-b",
      actorId: "user-b",
      grantId: "grant-b",
      relativePath: "theirs.txt",
    });
    clock.tick(1_000);

    // user-a's desktop reopens, holding its own folder only.
    expect(
      broker.openedDesktop({
        startedAt: clock.now() + 1,
        grantIds: ["grant-a"],
        actorId: "user-a",
      }),
    ).toBe(1);
    await mine.catch(() => {});

    // user-b's operation is still waiting for user-b's answer.
    const still = broker.statusFor("user-b").pending;
    expect(still).toHaveLength(1);
    expect(
      broker
        .statusFor("user-a")
        .pending.filter((pending) => pending.kind !== "cancel"),
    ).toEqual([]);

    broker.resolveDesktopOperation(
      {
        operationId: still[0]!.operationId,
        ok: true,
        result: "theirs",
      },
      "user-b",
    );
    await expect(theirs).resolves.toBe("theirs");
  });

  test("an operation on another folder is not ended by this desktop's reopening", async () => {
    const clock = clockFrom();
    const broker = createHostAccessBroker(clock.now);
    grantFor(broker, "grant-here", "user-a");
    grantFor(broker, "grant-elsewhere", "user-a");

    const elsewhere = broker.callHost({
      kind: "read_file",
      botId: "bot-a",
      actorId: "user-a",
      grantId: "grant-elsewhere",
      relativePath: "notes.txt",
    });
    clock.tick(1_000);

    expect(
      broker.openedDesktop({
        startedAt: clock.now() + 1,
        grantIds: ["grant-here"],
        actorId: "user-a",
      }),
    ).toBe(0);
    expect(broker.statusFor("user-a").pending).toHaveLength(1);
    broker.stop("user-a");
    await elsewhere.catch(() => {});
  });
});
