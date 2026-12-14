import { expect, test } from "bun:test";
import { createHermesAccountLifecycle } from "../src/agents/hermes-account-lifecycle";
import type {
  AgentHermesRun,
  AgentHermesRunStore,
} from "../src/agents/hermes-runs";

function fixture(options: { closed?: boolean; failAt?: string } = {}) {
  const events: string[] = [];
  let closed = options.closed ?? false;
  let owner = closed ? "owner-1" : "";
  let generation = 0;
  let running = true;
  let pid = 100;
  let credential = true;
  const cancelled: string[][] = [];
  const audits: Array<Record<string, unknown>> = [];
  const stop = (name: string) => {
    events.push(name);
    if (name === options.failAt) throw new Error(name);
  };
  const admission = {
    async withExclusive<T>(work: () => Promise<T>): Promise<T> {
      return work();
    },
    async withAdmission<T>(work: () => Promise<T>): Promise<T> {
      if (closed) throw new Error("being disconnected");
      return work();
    },
    async closeAdmission() {
      stop("close");
      if (closed) throw new Error("already being disconnected");
      closed = true;
      owner = "owner-1";
      return owner;
    },
    async openAdmission(candidate: string) {
      stop("open");
      if (candidate !== owner) throw new Error("not owned");
      closed = false;
      owner = "";
    },
    async recoverDisconnecting(finish: (value: string) => Promise<void>) {
      if (!closed) return false;
      if (!owner) throw new Error("no owner");
      await finish(owner);
      await this.openAdmission(owner);
      return true;
    },
    async close() {},
  };
  const active: AgentHermesRun[] = [
    {
      openbotRunId: "run-a",
      threadId: "t-a",
      botId: "bot-a",
      actorId: "person",
      hermesRunId: "hermes-a",
      sessionId: "s",
      sessionGeneration: 1,
      lastSeq: 0,
      status: "running",
      approvalId: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    {
      openbotRunId: "run-b",
      threadId: "t-b",
      botId: "other-company-bot",
      actorId: "person",
      hermesRunId: "hermes-b",
      sessionId: "s",
      sessionGeneration: 1,
      lastSeq: 0,
      status: "running",
      approvalId: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];
  const runs = {
    async listActive(botId: string) {
      return active.filter((run) => run.botId === botId);
    },
    async cancelForDisconnect(botIds: readonly string[]) {
      cancelled.push([...botIds]);
      return active.filter((run) => botIds.includes(run.botId)).length;
    },
  } as unknown as AgentHermesRunStore;
  const gateway = {
    async identity() {
      return { pid, generation: `generation-${generation}` };
    },
    async current() {
      return running
        ? {
            running: true,
            identity: { pid, generation: `generation-${generation}` },
          }
        : { running: false, identity: null };
    },
    async stop(identity: { pid: number; generation: string }) {
      stop("stop");
      if (identity.pid !== pid) throw new Error("identity changed");
      running = false;
    },
    async start(identity: { pid: number; generation: string }) {
      stop("start");
      if (running) throw new Error("still running");
      if (identity.generation !== `generation-${generation}`)
        throw new Error("generation changed");
      return startNew();
    },
    async startStopped() {
      stop("start");
      if (running) throw new Error("still running");
      return startNew();
    },
  };
  function startNew() {
    generation++;
    pid++;
    running = true;
    return { pid, generation: `generation-${generation}` };
  }
  const pool = {
    async clear() {
      stop("clear");
      credential = false;
      return { cleared: ["."] };
    },
    async verify() {
      stop("verify");
      if (credential) throw new Error("credential present");
    },
  };
  const audit = {
    async record(outcome: string, extra: Record<string, unknown> = {}) {
      stop("audit");
      audits.push({ outcome, ...extra });
    },
  };
  return {
    events,
    cancelled,
    audits,
    admission,
    runs,
    gateway,
    pool,
    audit,
    isClosed: () => closed,
    lifecycle: createHermesAccountLifecycle({
      installation: "company-a",
      provider: "openai-codex",
      botIds: ["bot-a"],
      admission,
      runs,
      gateway,
      pool,
      audit,
      hasRecoveryAudit: async () =>
        audits.some((row) => row.recovered === true),
    }),
  };
}

test("disconnect cancels only this company's Bots and opens only after verification", async () => {
  const f = fixture();
  expect(await f.lifecycle.disconnect("admin-1")).toEqual({ connected: false });
  expect(f.events).toEqual([
    "close",
    "stop",
    "clear",
    "start",
    "verify",
    "open",
    "audit",
  ]);
  expect(f.cancelled).toEqual([["bot-a"]]);
  expect(f.audits).toEqual([
    { outcome: "disconnected", actorUserId: "admin-1" },
  ]);
  expect(f.isClosed()).toBe(false);
});

test("a failed disconnect leaves the fence closed and records the failure", async () => {
  const f = fixture({ failAt: "clear" });
  await expect(f.lifecycle.disconnect("admin-1")).rejects.toThrow("clear");
  expect(f.isClosed()).toBe(true);
  expect(f.audits).toEqual([{ outcome: "failed", actorUserId: "admin-1" }]);
});

test("boot recovery finishes an interrupted disconnect and audits it once", async () => {
  const f = fixture({ closed: true });
  expect(await f.lifecycle.recover()).toBe(true);
  expect(f.events).toEqual([
    "stop",
    "clear",
    "start",
    "verify",
    "audit",
    "open",
  ]);
  expect(f.audits).toEqual([
    { outcome: "disconnected", recovered: true, recoveryOwner: "owner-1" },
  ]);
  expect(f.isClosed()).toBe(false);
  expect(await f.lifecycle.recover()).toBe(false);
  expect(f.audits).toHaveLength(1);
});

test("a retried logout finishes the previous failed disconnect instead of refusing forever", async () => {
  const f = fixture({ closed: true });
  expect(await f.lifecycle.disconnect("admin-2")).toEqual({ connected: false });
  expect(f.events).toEqual([
    "stop",
    "clear",
    "start",
    "verify",
    "audit",
    "open",
  ]);
  expect(f.isClosed()).toBe(false);
});

test("a new run is admitted only while the fence is open", async () => {
  const f = fixture();
  expect(await f.lifecycle.admitted(async () => "ok")).toBe("ok");
  await f.lifecycle.disconnect("admin-1");
  // The fake's openAdmission reopened it, so close only this check's fence.
  await f.admission.closeAdmission();
  await expect(
    f.lifecycle.admitted(async () => "must not run"),
  ).rejects.toThrow("being disconnected");
  await f.admission.openAdmission("owner-1");
});
