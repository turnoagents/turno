import { expect, test } from "bun:test";
import {
  createHermesDisconnect,
  type HermesDisconnectControl,
} from "../src/agents/hermes-disconnect";

function fixture(failAt?: string) {
  let closed = false;
  const events: string[] = [];
  const step = (name: string) => {
    events.push(name);
    if (name === failAt) throw new Error(name);
  };
  const control: HermesDisconnectControl = {
    async withExclusive<T>(work: () => Promise<T>): Promise<T> {
      return work();
    },
    async closeAdmission() {
      step("close");
      closed = true;
      return { pid: 100, generation: "old" };
    },
    async requestStopRuns() {
      step("requestStop");
    },
    async stopGateway() {
      step("stop");
    },
    async cancelRunsAndApprovals() {
      step("cancel");
    },
    async clearCredential() {
      step("clear");
    },
    async startGateway() {
      step("start");
      return { pid: 101, generation: "new" };
    },
    async verifyDisconnected() {
      step("verify");
    },
    async openAdmission() {
      step("open");
      closed = false;
    },
    async recordAudit(outcome) {
      events.push(`audit:${outcome}`);
    },
  };
  return { control, events, isClosed: () => closed };
}

test("disconnect opens admission only after the new process and missing credential are verified", async () => {
  const f = fixture();
  await createHermesDisconnect(f.control)();
  expect(f.events).toEqual([
    "close",
    "cancel",
    "requestStop",
    "stop",
    "clear",
    "start",
    "verify",
    "open",
    "audit:disconnected",
  ]);
  expect(f.isClosed()).toBe(false);
});

test("errors after closing admission leave it closed and record a failed attempt", async () => {
  for (const failure of [
    "stop",
    "cancel",
    "clear",
    "start",
    "verify",
    "open",
  ]) {
    const f = fixture(failure);
    await expect(createHermesDisconnect(f.control)()).rejects.toThrow(failure);
    expect(f.isClosed()).toBe(true);
    if (failure !== "open") expect(f.events).not.toContain("open");
    expect(f.events).toContain("audit:failed");
    expect(f.events).not.toContain("audit:disconnected");
  }
});

test("a refused second disconnect writes no audit row", async () => {
  const f = fixture();
  let continueStop = () => {};
  const stopping = new Promise<void>((resolve) => {
    continueStop = resolve;
  });
  f.control.stopGateway = async () => {
    await stopping;
  };
  const disconnect = createHermesDisconnect(f.control);
  const first = disconnect();
  await expect(disconnect()).rejects.toThrow("already being disconnected");
  continueStop();
  await first;
  expect(f.events.filter((event) => event.startsWith("audit:"))).toEqual([
    "audit:disconnected",
  ]);
});

test("a failed audit write after a successful disconnect is reported, not hidden", async () => {
  const f = fixture();
  f.control.recordAudit = async (outcome) => {
    if (outcome === "disconnected") throw new Error("audit unavailable");
  };
  await expect(createHermesDisconnect(f.control)()).rejects.toThrow(
    "audit unavailable",
  );
  expect(f.isClosed()).toBe(false);
});

test("a failed graceful stop still requires process termination", async () => {
  const f = fixture("requestStop");
  await createHermesDisconnect(f.control)();
  expect(f.events).toContain("stop");
  expect(f.isClosed()).toBe(false);
});

test("a stalled graceful stop is aborted before process termination", async () => {
  const f = fixture();
  let aborted = false;
  f.control.requestStopRuns = (signal) =>
    new Promise<void>((_, reject) => {
      signal.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("aborted"));
      });
    });
  f.control.stopGateway = async () => {
    expect(aborted).toBe(true);
    f.events.push("stop");
  };
  await createHermesDisconnect(f.control, 5)();
  expect(f.events).toContain("stop");
  expect(f.isClosed()).toBe(false);
});

test("concurrent disconnects do not interleave operations", async () => {
  const f = fixture();
  let continueStop = () => {};
  const stopping = new Promise<void>((resolve) => {
    continueStop = resolve;
  });
  f.control.stopGateway = async () => {
    f.events.push("stop");
    await stopping;
  };
  const disconnect = createHermesDisconnect(f.control);
  const first = disconnect();
  await expect(disconnect()).rejects.toThrow("already being disconnected");
  continueStop();
  await first;
  expect(f.events.filter((event) => event === "close")).toHaveLength(1);
});

test("a reused process identity cannot release admission", async () => {
  const f = fixture();
  f.control.startGateway = async () => ({ pid: 100, generation: "old" });
  await expect(createHermesDisconnect(f.control)()).rejects.toThrow(
    "new gateway process",
  );
  expect(f.isClosed()).toBe(true);
});
