import { describe, expect, test } from "bun:test";
import type { BaseEvent } from "@ag-ui/client";
import { from, type Observable, Subject } from "rxjs";
import type { Scope } from "../src/model-accounts/pool";
import {
  createProfileProxySupervisor,
  type ProxyProcess,
  type ProxySpawnInput,
} from "../src/model-accounts/profile-proxy";
import {
  createProxyRunGuard,
  PROXY_RUN_FAILED_SENTENCE,
  type ProxyRunAudit,
} from "../src/model-accounts/proxy-runs";

const owner: Scope = { kind: "person", userId: "alice" };

function harness(options: {
  routed?: boolean;
  healthy?: boolean[];
  restart?: "ok" | "throws";
}) {
  const audits: ProxyRunAudit[] = [];
  const restarts: Scope[] = [];
  let activeRuns = 0;
  const health = [...(options.healthy ?? [true])];
  const guard = createProxyRunGuard({
    routeOf: (botId) =>
      options.routed === false || botId !== "bot-1"
        ? undefined
        : { ownerScope: owner },
    healthy: async () =>
      health.length > 1 ? (health.shift() as boolean) : (health[0] ?? false),
    restart: async (scope) => {
      restarts.push(scope);
      if (options.restart === "throws") throw new Error("spawn failed");
    },
    audit: async (event) => {
      audits.push(event);
    },
    beginRun: () => {
      activeRuns += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        activeRuns -= 1;
      };
    },
  });
  return { guard, audits, restarts, activeRuns: () => activeRuns };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function collect(stream: Observable<BaseEvent>): Promise<BaseEvent[]> {
  return new Promise((resolve, reject) => {
    const out: BaseEvent[] = [];
    stream.subscribe({
      next: (event) => out.push(event),
      error: reject,
      complete: () => resolve(out),
    });
  });
}

describe("before a run starts", () => {
  test("Solo refuses an already provisioned company proxy even when healthy", async () => {
    let checked = 0;
    const guard = createProxyRunGuard({
      routeOf: () => ({ ownerScope: { kind: "company" } }),
      allowed: async () => false,
      healthy: async () => {
        checked++;
        return true;
      },
      restart: async () => {
        throw Error("must not restart");
      },
      audit: async () => {},
    });
    expect(await guard.gate("bot-1")).toBe(
      "Company model accounts are not available in Solo mode.",
    );
    expect(checked).toBe(0);
  });
  test("a Bot that is not routed through a proxy is never gated", async () => {
    const { guard, restarts } = harness({ routed: false });
    expect(await guard.gate("bot-1")).toBeNull();
    expect(restarts).toEqual([]);
  });

  test("a healthy proxy lets the run go, with no restart", async () => {
    const { guard, restarts } = harness({ healthy: [true] });
    expect(await guard.gate("bot-1")).toBeNull();
    expect(restarts).toEqual([]);
  });

  test("a dead proxy is started again and the run goes", async () => {
    const { guard, restarts, audits } = harness({ healthy: [false, true] });
    expect(await guard.gate("bot-1")).toBeNull();
    expect(restarts).toEqual([owner]);
    expect(audits).toEqual([]);
  });

  test("a proxy that cannot be started refuses the run with the sentence, and is audited", async () => {
    const { guard, audits } = harness({ healthy: [false], restart: "throws" });
    expect(await guard.gate("bot-1")).toBe(PROXY_RUN_FAILED_SENTENCE);
    expect(audits).toEqual([
      {
        botId: "bot-1",
        scope: owner,
        phase: "pre_run",
        reason: "proxy_not_started",
      },
    ]);
  });

  test("a proxy that starts but still does not answer refuses the run, and is audited", async () => {
    const { guard, audits } = harness({ healthy: [false, false] });
    expect(await guard.gate("bot-1")).toBe(PROXY_RUN_FAILED_SENTENCE);
    expect(audits[0]).toMatchObject({
      phase: "pre_run",
      reason: "proxy_unhealthy_after_restart",
    });
  });
});

describe("during a run", () => {
  const events = (...list: Array<Record<string, unknown>>) =>
    from(list as unknown as BaseEvent[]);

  test("a run holds a lease until its terminal event", async () => {
    const { guard, activeRuns } = harness({});
    const events = new Subject<BaseEvent>();
    const subscription = guard
      .mapStream(events.asObservable(), "bot-1")
      .subscribe();
    events.next({ type: "RUN_STARTED" } as unknown as BaseEvent);
    expect(activeRuns()).toBe(1);
    events.next({ type: "RUN_FINISHED" } as unknown as BaseEvent);
    expect(activeRuns()).toBe(0);
    subscription.unsubscribe();
  });

  test("a built-in run names its account's scope directly", async () => {
    const { guard, audits, restarts } = harness({ routed: false });
    const out = await collect(
      guard.mapStream(
        events(
          { type: "RUN_STARTED" },
          { type: "RUN_ERROR", message: "fetch failed" },
        ),
        "builtin-1",
        owner,
      ),
    );
    expect((out[2] as unknown as { message: string }).message).toBe(
      PROXY_RUN_FAILED_SENTENCE,
    );
    expect(audits[0]).toMatchObject({ botId: "builtin-1", scope: owner });
    await tick();
    expect(restarts).toEqual([owner]);
  });

  test("a connection failure of a routed Bot ends the run with the sentence, is audited, and restarts the proxy", async () => {
    const { guard, audits, restarts } = harness({});
    const out = await collect(
      guard.mapStream(
        events(
          { type: "RUN_STARTED" },
          { type: "RUN_ERROR", message: "Connection error." },
        ),
        "bot-1",
      ),
    );
    expect(out.map((event) => String(event.type))).toEqual([
      "RUN_STARTED",
      "CUSTOM",
      "RUN_ERROR",
    ]);
    // The app translates by this code (ERR-1), carried by the CUSTOM event just before the RUN_ERROR;
    // the English sentence is only the fallback in the RUN_ERROR's message.
    expect(out[1]).toMatchObject({
      name: "openbot.error",
      value: { code: "model_proxy_unavailable" },
    });
    expect((out[2] as unknown as { message: string }).message).toBe(
      PROXY_RUN_FAILED_SENTENCE,
    );
    expect(audits).toEqual([
      {
        botId: "bot-1",
        scope: owner,
        phase: "mid_run",
        reason: "proxy_connection_failed",
      },
    ]);
    await tick();
    expect(restarts).toEqual([owner]);
  });

  test.each([
    "Connection error.",
    "ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()",
    "peer closed connection without sending complete message body: incomplete chunked read",
    "RemoteProtocolError: Server disconnected without sending a response.",
  ])(
    "a dropped socket to the proxy (%s) is the sentence, not the text",
    async (message) => {
      const { guard, audits } = harness({});
      const out = await collect(
        guard.mapStream(
          events({ type: "RUN_STARTED" }, { type: "RUN_ERROR", message }),
          "bot-1",
        ),
      );
      expect((out[2] as unknown as { message: string }).message).toBe(
        PROXY_RUN_FAILED_SENTENCE,
      );
      expect(audits).toHaveLength(1);
    },
  );

  test("a model's own refusal is not a proxy failure and passes through untouched", async () => {
    const { guard, audits } = harness({});
    const refusal = {
      type: "RUN_ERROR",
      message: "Error code: 400 - Invalid model name",
    };
    const out = await collect(guard.mapStream(events(refusal), "bot-1"));
    expect(out).toEqual([refusal as unknown as BaseEvent]);
    expect(audits).toEqual([]);
  });

  test("a Bot that is not routed keeps its own errors", async () => {
    const { guard, audits } = harness({ routed: false });
    const error = { type: "RUN_ERROR", message: "Connection error." };
    expect(await collect(guard.mapStream(events(error), "bot-9"))).toEqual([
      error as unknown as BaseEvent,
    ]);
    expect(audits).toEqual([]);
  });

  test("only RUN_ERROR events are changed, never a text that happens to say the same", async () => {
    const { guard, audits } = harness({});
    const text = { type: "TEXT_MESSAGE_CONTENT", delta: "Connection error." };
    expect(await collect(guard.mapStream(events(text), "bot-1"))).toEqual([
      text as unknown as BaseEvent,
    ]);
    expect(audits).toEqual([]);
  });
});

describe("the proxy comes back on the same address after a restart", () => {
  test("restart kills the old process, starts a new one, and reports the new port", async () => {
    const spawned: ProxySpawnInput[] = [];
    const killed: number[] = [];
    let port = 41000;
    const spawn = async (input: ProxySpawnInput): Promise<ProxyProcess> => {
      spawned.push(input);
      const own = port++;
      return {
        port: own,
        kill: () => killed.push(own),
        exited: new Promise(() => {}),
      };
    };
    const supervisor = createProfileProxySupervisor({
      python: "python3",
      source: "/src",
      script: "/s.py",
      spawn,
    });
    const home = `${process.env.TMPDIR ?? "/tmp"}/openbot-proxy-restart-${crypto.randomUUID()}`;
    const first = await supervisor.ensure("person:alice", home);
    expect(supervisor.portOf("person:alice")).toBe(first.port);
    const second = await supervisor.restart("person:alice", home);
    expect(killed).toEqual([first.port]);
    expect(second.port).not.toBe(first.port);
    expect(supervisor.portOf("person:alice")).toBe(second.port);
    expect(spawned).toHaveLength(2);
    expect(supervisor.portOf("person:nobody")).toBeUndefined();
  });
});
