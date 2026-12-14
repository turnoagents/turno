import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HermesBridge } from "../../agent-hermes/src/bridge";
import { FakeHermes } from "../../agent-hermes/tests/fake-hermes";
import { createAgentFetch } from "../src/agents/endpoint";
import { createHermesAdmission } from "../src/agents/hermes-admission";
import { recoverHermesOnBoot } from "../src/agents/hermes-boot-recovery";

const url = process.env.TEST_DATABASE_URL;
const integration = url ? test : test.skip;

integration(
  "failed boot recovery keeps the persistent fence closed",
  async () => {
    const admission = createHermesAdmission(
      url as string,
      `test-${randomUUID()}`,
    );
    try {
      await admission.closeAdmission();
      await expect(
        admission.recoverDisconnecting(async () => {
          throw new Error("pool cleanup failed");
        }),
      ).rejects.toThrow("pool cleanup failed");
      expect((await admission.state()).state).toBe("disconnecting");
      await expect(
        admission.withAdmission(async () => "unsafe"),
      ).rejects.toThrow("being disconnected");
    } finally {
      await admission.close();
    }
  },
);

integration(
  "boot finishes a disconnect after the previous server is killed",
  async () => {
    const installation = `test-${randomUUID()}`;
    const crashed = Bun.spawn(
      [process.execPath, "tests/fixtures/hermes-admission-crash.ts"],
      {
        env: { ...process.env, TEST_INSTALLATION: installation },
        stdout: "ignore",
        stderr: "pipe",
      },
    );
    expect(await crashed.exited).not.toBe(0);
    const admission = createHermesAdmission(url as string, installation);
    let poolPresent = true;
    let calls = 0;
    let audit = 0;
    const steps: string[] = [];
    try {
      expect((await admission.state()).state).toBe("disconnecting");
      await expect(
        admission.withAdmission(async () => {
          calls++;
        }),
      ).rejects.toThrow();
      const control = {
        recoverDisconnecting: admission.recoverDisconnecting.bind(admission),
        async cancelRunsAndApprovals() {
          steps.push("cancel");
        },
        async stopGateway() {
          steps.push("stop");
        },
        async clearCredential() {
          steps.push("clear");
          poolPresent = false;
        },
        async startAndVerify() {
          steps.push("verify");
          expect(poolPresent).toBe(false);
        },
        async auditRecovery() {
          steps.push("audit");
          audit++;
        },
      };
      expect(await recoverHermesOnBoot(control)).toBe(true);
      expect(steps).toEqual(["cancel", "stop", "clear", "verify", "audit"]);
      expect(await admission.state()).toEqual({ state: "open", since: null });
      expect(poolPresent).toBe(false);
      expect(calls).toBe(0);
      expect(audit).toBe(1);
      expect(await recoverHermesOnBoot(control)).toBe(false);
      expect(audit).toBe(1);
    } finally {
      await admission.close();
    }
  },
);

integration(
  "parallel first boots initialize the fence without racing",
  async () => {
    const installation = `test-${randomUUID()}`;
    const instances = Array.from({ length: 4 }, () =>
      createHermesAdmission(url as string, installation),
    );
    try {
      expect(
        await Promise.all(
          instances.map((instance) => instance.withAdmission(async () => "ok")),
        ),
      ).toEqual(["ok", "ok", "ok", "ok"]);
    } finally {
      await Promise.all(instances.map((instance) => instance.close()));
    }
  },
);

integration(
  "the durable fence serializes starts and logouts across server instances",
  async () => {
    const name = `test-${randomUUID()}`;
    const first = createHermesAdmission(url as string, name);
    const second = createHermesAdmission(url as string, name);
    let release = () => {};
    let entered = () => {};
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const running = first.withAdmission(async () => {
        entered();
        await hold;
        return "admitted";
      });
      await inside;
      let fenced = false;
      const close = second.closeAdmission().then((owner) => {
        fenced = true;
        return owner;
      });
      await Bun.sleep(25);
      expect(fenced).toBe(false);
      release();
      expect(await running).toBe("admitted");
      const owner = await close;
      expect(fenced).toBe(true);
      await expect(
        first.withAdmission(async () => "must not run"),
      ).rejects.toThrow("being disconnected");
      await expect(first.closeAdmission()).rejects.toThrow(
        "already being disconnected",
      );
      await expect(first.openAdmission("wrong-owner")).rejects.toThrow(
        "not owned",
      );
      // A new server instance observes the closed state; an in-memory mutex would not.
      const restarted = createHermesAdmission(url as string, name);
      try {
        const recoveryState = await restarted.state();
        expect(recoveryState.state).toBe("disconnecting");
        expect(Number.isFinite(Date.parse(recoveryState.since ?? ""))).toBe(
          true,
        );
        await expect(
          restarted.withAdmission(async () => "must not run"),
        ).rejects.toThrow("being disconnected");
        await restarted.openAdmission(owner);
        expect(await restarted.state()).toEqual({ state: "open", since: null });
        expect(await first.withAdmission(async () => "admitted again")).toBe(
          "admitted again",
        );
      } finally {
        await restarted.close();
      }
    } finally {
      release();
      await first.close();
      await second.close();
    }
  },
);

integration(
  "a new run waits for the fence and is refused once it closes",
  async () => {
    const name = `test-${randomUUID()}`;
    const admission = createHermesAdmission(url as string, name);
    const endpoint = "http://127.0.0.1:47821/ag-ui";
    let release = () => {};
    let entered = () => {};
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const fetchRun = createAgentFetch({
      allowPrivateHosts: true,
      managedEndpoints: [endpoint],
      admission: {
        endpoints: new Set([endpoint]),
        withAdmission: (work) => admission.withAdmission(work),
      },
      fetchImpl: async () => {
        calls++;
        entered();
        await hold;
        return new Response("ok", { status: 200 });
      },
    });
    try {
      const before = fetchRun(endpoint, {
        method: "POST",
        body: "{}",
      });
      await inside;
      let closed = false;
      const closing = admission.closeAdmission().then((owner) => {
        closed = true;
        return owner;
      });
      await Bun.sleep(25);
      expect(closed).toBe(false);
      release();
      expect((await before).status).toBe(200);
      const owner = await closing;
      expect(closed).toBe(true);
      await expect(
        fetchRun(endpoint, { method: "POST", body: "{}" }),
      ).rejects.toThrow("being disconnected");
      expect(calls).toBe(1);
      await admission.openAdmission(owner);
    } finally {
      release();
      await admission.close();
    }
  },
);

integration(
  "concurrent starts either run before the fence or are refused, never after",
  async () => {
    const name = `test-${randomUUID()}`;
    const first = createHermesAdmission(url as string, name);
    const second = createHermesAdmission(url as string, name);
    const closer = createHermesAdmission(url as string, name);
    let started = 0;
    let afterClose = 0;
    let release = () => {};
    let both = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      both = resolve;
    });
    const start = (id: string) =>
      first.withAdmission(async () => {
        started++;
        if (started === 2) both();
        await hold;
        return id;
      });
    try {
      const one = start("one");
      const two = start("two");
      await Promise.race([entered, Bun.sleep(250)]);
      let closed = false;
      const closing = closer.closeAdmission().then((value) => {
        closed = true;
        return value;
      });
      await Bun.sleep(25);
      expect(closed).toBe(false);
      release();
      const owner = await closing;
      const results = await Promise.allSettled([one, two]);
      // Either both share locks were already admitted, or the close won one of them.
      expect(started).toBeGreaterThanOrEqual(1);
      expect(started).toBeLessThanOrEqual(2);
      expect(
        results.filter((result) => result.status === "fulfilled").length,
      ).toBe(started);
      await expect(
        second.withAdmission(async () => {
          afterClose++;
        }),
      ).rejects.toThrow("being disconnected");
      expect(afterClose).toBe(0);
      await closer.openAdmission(owner);
    } finally {
      release();
      await first.close();
      await second.close();
      await closer.close();
    }
  },
);

integration(
  "the bridge keeps the database fence until Hermes accepts the run",
  async () => {
    const name = `test-${randomUUID()}`;
    const admission = createHermesAdmission(url as string, name);
    const closer = createHermesAdmission(url as string, name);
    let release = () => {};
    let signalEntered = () => {};
    const entered = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    class SlowHermes extends FakeHermes {
      override async createRun(
        input: string,
        sessionId: string,
        signal?: AbortSignal,
        options?: { idempotencyKey?: string },
      ) {
        signalEntered();
        await wait;
        return super.createRun(input, sessionId, signal, options);
      }
    }
    const hermes = new SlowHermes([
      [{ event: "run.completed", seq: 0, output: "ok" }],
    ]);
    const bridge = new HermesBridge(
      {
        host: "127.0.0.1",
        port: 1,
        agentToken: "test-agent",
        hermesBaseUrl: "http://127.0.0.1:1",
        hermesApiKey: "test-key",
        maxInputChars: 100,
        maxOutputChars: 100,
        maxConcurrent: 2,
        runTimeoutMs: 2000,
        pendingTtlMs: 60000,
        maxBodyBytes: 10000,
      },
      { hermes, admission, log: () => {} },
    );
    const request = (runId: string) =>
      new Request("http://test/ag-ui", {
        method: "POST",
        headers: {
          authorization: "Bearer test-agent",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          threadId: runId,
          runId,
          messages: [{ role: "user", content: "hello" }],
        }),
      });
    try {
      const before = bridge.handle(request("before"));
      await entered;
      let closed = false;
      const closing = closer.closeAdmission().then((owner) => {
        closed = true;
        return owner;
      });
      await Bun.sleep(25);
      expect(closed).toBe(false);
      release();
      const first = await before;
      expect(first.status).toBe(200);
      await first.text();
      const owner = await closing;
      expect(closed).toBe(true);
      expect((await bridge.handle(request("after"))).status).toBe(503);
      expect(hermes.creates).toHaveLength(1);
      await closer.openAdmission(owner);
    } finally {
      release();
      await admission.close();
      await closer.close();
    }
  },
);

integration(
  "exactly one concurrent logout owns a fence and other installations stay available",
  async () => {
    const name = `test-${randomUUID()}`;
    const first = createHermesAdmission(url as string, name);
    const second = createHermesAdmission(url as string, name);
    const other = createHermesAdmission(url as string, `test-${randomUUID()}`);
    try {
      const outcomes = await Promise.allSettled([
        first.closeAdmission(),
        second.closeAdmission(),
      ]);
      const winners = outcomes.filter(
        (result) => result.status === "fulfilled",
      );
      expect(winners).toHaveLength(1);
      expect(
        outcomes.filter((result) => result.status === "rejected"),
      ).toHaveLength(1);
      expect(await other.withAdmission(async () => "other installation")).toBe(
        "other installation",
      );
      const winner = winners[0];
      if (winner?.status !== "fulfilled") throw new Error("No fence owner");
      await first.openAdmission(winner.value);
    } finally {
      await first.close();
      await second.close();
      await other.close();
    }
  },
);
