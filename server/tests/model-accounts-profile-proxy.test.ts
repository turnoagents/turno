import { describe, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createProfileProxySupervisor,
  PROXY_PORT_FILE,
  PROXY_UPSTREAMS,
  type ProxyProcess,
  type ProxySpawnInput,
  spawnProfileProxy,
} from "../src/model-accounts/profile-proxy";
import {
  type LedgerRow,
  ledgerToCostRows,
  parseUsageLedger,
} from "../src/model-accounts/usage-ledger";
import { costMicroUsd } from "../src/usage/prices";

const source = process.env.HERMES_TEST_SOURCE;
const python = process.env.HERMES_TEST_PYTHON;

function fakeSpawn() {
  const inputs: ProxySpawnInput[] = [];
  const kills: number[] = [];
  const failPorts = new Set<number>();
  let nextPort = 41000;
  const processes: Array<{ resolveExit: (code: number) => void }> = [];
  const spawn = async (input: ProxySpawnInput): Promise<ProxyProcess> => {
    inputs.push(input);
    const port = input.port && input.port > 0 ? input.port : nextPort++;
    if (failPorts.has(port)) throw new Error("bind_failed");
    let resolveExit!: (code: number) => void;
    const exited = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    processes.push({ resolveExit });
    return {
      port,
      kill: () => {
        kills.push(port);
        resolveExit(0);
      },
      exited,
    };
  };
  return {
    spawn,
    inputs,
    kills,
    failPorts,
    exitCurrent: (code = 0) =>
      processes[processes.length - 1]?.resolveExit(code),
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("profile proxy supervisor", () => {
  test("token is a 0600 file in the profile, reused across calls, and never handed to the spawner", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-proxy-sup-"));
    try {
      const home = join(dir, "profile");
      const f = fakeSpawn();
      const supervisor = createProfileProxySupervisor({
        python: "python3",
        source: "/src",
        script: "/s.py",
        spawn: f.spawn,
      });
      const first = await supervisor.ensure("person:alice", home);
      const second = await supervisor.ensure("person:alice", home);
      expect(second.token).toBe(first.token);
      expect(first.token.length).toBeGreaterThanOrEqual(32);
      expect(f.inputs).toHaveLength(1);
      expect(JSON.stringify(f.inputs[0])).not.toContain(first.token);
      const mode = (await stat(join(home, "openbot-proxy-token"))).mode & 0o777;
      expect(mode).toBe(0o600);
      expect(await readFile(join(home, "openbot-proxy-token"), "utf8")).toBe(
        first.token,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("concurrent callers share one start, not one process each (#559)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-proxy-race-"));
    try {
      const f = fakeSpawn();
      let spawned = 0;
      const supervisor = createProfileProxySupervisor({
        python: "python3",
        source: "/src",
        script: "/s.py",
        spawn: async (input) => {
          spawned += 1;
          await Bun.sleep(50);
          return f.spawn(input);
        },
      });
      const home = join(dir, "profile");
      const handles = await Promise.all([
        supervisor.ensure("person:race", home),
        supervisor.ensure("person:race", home),
        supervisor.ensure("person:race", home),
      ]);
      expect(spawned).toBe(1);
      expect(f.inputs).toHaveLength(1);
      expect(new Set(handles.map((handle) => handle.port)).size).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the upstream table is written from the platform's fixed constants", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-proxy-up-"));
    try {
      const f = fakeSpawn();
      const supervisor = createProfileProxySupervisor({
        python: "python3",
        source: "/src",
        script: "/s.py",
        spawn: f.spawn,
      });
      await supervisor.ensure("company", join(dir, "company"));
      const written = JSON.parse(
        await readFile(
          join(dir, "company", "openbot-proxy-upstreams.json"),
          "utf8",
        ),
      );
      expect(written).toEqual(PROXY_UPSTREAMS);
      expect(written.openrouter).toBe("https://openrouter.ai/api/v1");
      expect(
        Object.values(written).every((url) =>
          String(url).startsWith("https://"),
        ),
      ).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the base URL names the provider route, and the port is the one the child reported", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-proxy-url-"));
    try {
      const f = fakeSpawn();
      const supervisor = createProfileProxySupervisor({
        python: "python3",
        source: "/src",
        script: "/s.py",
        spawn: f.spawn,
      });
      const handle = await supervisor.ensure("person:bob", join(dir, "bob"));
      expect(handle.baseUrlFor("openai-api")).toBe(
        `http://127.0.0.1:${handle.port}/p/openai-api/v1`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("after the child exits, the next call reuses the saved port; stop kills and forgets it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-proxy-restart-"));
    try {
      const f = fakeSpawn();
      const supervisor = createProfileProxySupervisor({
        python: "python3",
        source: "/src",
        script: "/s.py",
        spawn: f.spawn,
      });
      const home = join(dir, "carol");
      const first = await supervisor.ensure("person:carol", home);
      const portFile = join(home, PROXY_PORT_FILE);
      expect((await stat(portFile)).mode & 0o777).toBe(0o600);
      expect(await readFile(portFile, "utf8")).toBe(`${first.port}\n`);
      f.exitCurrent(0);
      await tick();
      expect(supervisor.isRunning("person:carol")).toBe(false);
      const second = await supervisor.ensure("person:carol", home);
      expect(second.port).toBe(first.port);
      expect(second.portChanged).toBe(false);
      expect(f.inputs).toHaveLength(2);
      expect(f.inputs[1]?.port).toBe(first.port);
      expect(supervisor.stop("person:carol")).toBe(true);
      expect(f.kills).toEqual([second.port]);
      expect(supervisor.isRunning("person:carol")).toBe(false);
      expect(supervisor.stop("person:carol")).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("sweep stops a scope after 15 minutes with no request and no run", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-proxy-idle-"));
    try {
      const f = fakeSpawn();
      let clock = 1_000_000;
      const supervisor = createProfileProxySupervisor({
        python: "python3",
        source: "/src",
        script: "/s.py",
        spawn: f.spawn,
        now: () => clock,
        idleMs: 15 * 60_000,
      });
      await supervisor.ensure("person:alice", join(dir, "alice"));
      clock += 14 * 60_000;
      expect(supervisor.sweep()).toEqual([]);
      clock += 60_000 + 1;
      expect(supervisor.sweep()).toEqual(["person:alice"]);
      expect(supervisor.isRunning("person:alice")).toBe(false);
      expect(f.kills).toEqual([41000]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("an active run holds the scope past 20 minutes, then it can go idle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-proxy-lease-"));
    try {
      const f = fakeSpawn();
      let clock = 2_000_000;
      const supervisor = createProfileProxySupervisor({
        python: "python3",
        source: "/src",
        script: "/s.py",
        spawn: f.spawn,
        now: () => clock,
        idleMs: 15 * 60_000,
        runLeaseMs: 2 * 60 * 60_000,
      });
      await supervisor.ensure("person:bob", join(dir, "bob"));
      const release = supervisor.beginRun("person:bob");
      clock += 20 * 60_000;
      expect(supervisor.sweep()).toEqual([]);
      expect(supervisor.isRunning("person:bob")).toBe(true);
      release();
      clock += 15 * 60_000 + 1;
      expect(supervisor.sweep()).toEqual(["person:bob"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a saved port that is taken falls back to another and reports portChanged", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-proxy-port-"));
    try {
      const f = fakeSpawn();
      const supervisor = createProfileProxySupervisor({
        python: "python3",
        source: "/src",
        script: "/s.py",
        spawn: f.spawn,
      });
      const home = join(dir, "dave");
      const first = await supervisor.ensure("person:dave", home);
      f.exitCurrent(0);
      await tick();
      f.failPorts.add(first.port);
      const second = await supervisor.ensure("person:dave", home);
      expect(second.port).not.toBe(first.port);
      expect(second.portChanged).toBe(true);
      expect(await readFile(join(home, PROXY_PORT_FILE), "utf8")).toBe(
        `${second.port}\n`,
      );
      expect(second.baseUrlFor("openai-api")).toContain(
        `127.0.0.1:${second.port}`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a relative home is refused before anything is written or started", async () => {
    const f = fakeSpawn();
    const supervisor = createProfileProxySupervisor({
      python: "python3",
      source: "/src",
      script: "/s.py",
      spawn: f.spawn,
    });
    await expect(
      supervisor.ensure("person:x", "relative/home"),
    ).rejects.toThrow("proxy_home_not_absolute");
    expect(f.inputs).toHaveLength(0);
  });
});

describe.skipIf(!source || !python)(
  "profile proxy with the real Hermes runtime",
  () => {
    test("starts, answers health, refuses a foreign bearer, and reports no account with 503", async () => {
      const dir = await mkdtemp(join(tmpdir(), "openbot-proxy-real-"));
      const home = join(dir, "profile");
      try {
        await mkdir(home);
        await writeFile(
          join(home, "config.yaml"),
          "auth:\n  adopt_external_logins: false\n",
        );
        const supervisor = createProfileProxySupervisor({
          python: python as string,
          source: source as string,
          script: join(import.meta.dir, "../scripts/hermes-profile-proxy.py"),
          spawn: spawnProfileProxy,
          idleSeconds: 60,
        });
        const handle = await supervisor.ensure("person:real", home);
        const health = await fetch(`http://127.0.0.1:${handle.port}/health`);
        expect(health.status).toBe(200);
        const refused = await fetch(
          `${handle.baseUrlFor("mistral")}/chat/completions`,
          {
            method: "POST",
            headers: {
              authorization: "Bearer not-the-token",
              "content-type": "application/json",
            },
            body: JSON.stringify({ model: "m", messages: [] }),
          },
        );
        expect(refused.status).toBe(401);
        expect(await refused.text()).not.toContain(handle.token);
        const empty = await fetch(
          `${handle.baseUrlFor("mistral")}/chat/completions`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${handle.token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ model: "m", messages: [] }),
          },
        );
        expect(empty.status).toBe(503);
        expect(await empty.json()).toMatchObject({
          error: { type: "no_available_account" },
        });
        const firstPort = handle.port;
        expect(supervisor.stop("person:real")).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 200));
        const again = await supervisor.ensure("person:real", home);
        expect(again.port).toBe(firstPort);
        expect(again.portChanged).toBe(false);
        expect(
          (await fetch(`http://127.0.0.1:${again.port}/health`)).status,
        ).toBe(200);
        expect(supervisor.stop("person:real")).toBe(true);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }, 60_000);
  },
);

describe("usage ledger to cost rows", () => {
  const ledger = [
    '{"ts":"2026-11-12T10:00:00Z","provider":"openrouter","accountId":"acc-a","accountLabel":"Conta A","model":"m","status":402,"stream":false,"answered":false}',
    '{"ts":"2026-11-12T10:00:01Z","provider":"openrouter","accountId":"acc-b","accountLabel":"Conta B","model":"m","status":200,"stream":false,"answered":true,"promptTokens":5,"completionTokens":1}',
    '{"ts":"2026-11-12T10:01:00Z","provider":"openai-codex","accountId":"acc-c","accountLabel":"ChatGPT","model":"gpt","status":200,"stream":true,"answered":true,"promptTokens":11,"completionTokens":2}',
    '{"ts":"2026-11-12T10:02:00Z","provider":"groq","accountId":"acc-d","accountLabel":"Empresa","model":"m","status":500,"stream":false,"answered":true}',
    '{"ts":"2026-11-12T10:03:00Z","provider":"groq","accountId":null,"accountLabel":null,"model":"m","status":503,"stream":false,"answered":false}',
    "not json at all",
    '{"provider":"groq"}',
  ].join("\n");

  test("bad lines are ignored and every row keeps its account", () => {
    const rows = parseUsageLedger(ledger);
    expect(rows).toHaveLength(5);
    expect(rows[1]).toMatchObject({
      accountId: "acc-b",
      promptTokens: 5,
      answered: true,
    });
  });

  test("only answered attempts are charged, each to the account that answered", () => {
    const owners: Record<
      string,
      { kind: "api_key" | "subscription"; ownerType: "person" | "company" }
    > = {
      "acc-b": { kind: "api_key", ownerType: "person" },
      "acc-c": { kind: "subscription", ownerType: "person" },
      "acc-d": { kind: "api_key", ownerType: "company" },
    };
    const costs = ledgerToCostRows(
      parseUsageLedger(ledger),
      (id) => owners[id] ?? null,
    );
    expect(
      costs.map((row) => [row.accountId, row.source, row.outcome]),
    ).toEqual([
      ["acc-b", "person_key", "ok"],
      ["acc-c", "hermes_plan", "ok"],
      ["acc-d", "company_key", "error"],
    ]);
    expect(costs[1]).toMatchObject({
      accountLabel: "ChatGPT",
      inputTokens: 11,
      outputTokens: 2,
    });
    expect(JSON.stringify(costs)).not.toContain("fake-key");
  });

  test("an account the pool no longer knows is recorded as unknown, never dropped", () => {
    const costs = ledgerToCostRows(parseUsageLedger(ledger), () => null);
    expect(costs.every((row) => row.source === "unknown")).toBe(true);
    expect(costs).toHaveLength(3);
  });

  test("ledger rows are plain data, not parsed into anything executable", () => {
    const row: LedgerRow = parseUsageLedger(ledger)[0] as LedgerRow;
    expect(typeof row.status).toBe("number");
    expect(row.answered).toBe(false);
  });
});

describe("prompt cache in the ledger and the cost", () => {
  /*
   * THE LEDGER IS THE ONLY PLACE A HERMES CALL'S TOKENS ARE COUNTED, so a field it does not read is
   * a cost the deployment cannot see. The counts were reported by the provider and dropped here:
   * `parseUsageLedger` kept prompt and completion only, and `recordProxiedUsage` priced with the
   * cache hardcoded to null, which bills a cached prefix at the full input rate.
   */
  test("a line carrying cache counts keeps them, and one without says null rather than zero", () => {
    const rows = parseUsageLedger(
      [
        '{"ts":"2026-11-13T10:00:00Z","provider":"deepseek","accountId":"acc-a","model":"deepseek-flash","status":200,"stream":false,"answered":true,"promptTokens":900,"completionTokens":40,"cacheReadTokens":800,"cacheWriteTokens":0}',
        '{"ts":"2026-11-13T10:01:00Z","provider":"anthropic","accountId":"acc-b","model":"claude","status":200,"stream":true,"answered":true,"promptTokens":120,"completionTokens":9,"cacheReadTokens":0,"cacheWriteTokens":300}',
        '{"ts":"2026-11-13T10:02:00Z","provider":"openrouter","accountId":"acc-c","model":"m","status":200,"stream":false,"answered":true,"promptTokens":5,"completionTokens":1}',
      ].join("\n"),
    );
    expect(rows[0]).toMatchObject({
      cacheReadTokens: 800,
      cacheWriteTokens: 0,
    });
    expect(rows[1]).toMatchObject({
      cacheReadTokens: 0,
      cacheWriteTokens: 300,
    });
    // The provider said nothing about the cache. That is not "the cache was cold".
    expect(rows[2]).toMatchObject({
      cacheReadTokens: null,
      cacheWriteTokens: null,
    });
  });

  test("the cost rows carry the counts through to the pricing", () => {
    const costs = ledgerToCostRows(
      parseUsageLedger(
        '{"ts":"2026-11-13T10:00:00Z","provider":"deepseek","accountId":"acc-a","model":"deepseek-flash","status":200,"stream":false,"answered":true,"promptTokens":900,"completionTokens":40,"cacheReadTokens":800,"cacheWriteTokens":0}',
      ),
      () => ({ kind: "api_key", ownerType: "company" }),
    );
    expect(costs[0]).toMatchObject({
      inputTokens: 900,
      outputTokens: 40,
      cacheReadTokens: 800,
      cacheWriteTokens: 0,
    });
  });

  test("a cached prefix is priced below the same tokens sent fresh", () => {
    // DeepSeek's published rates: 0.027 USD per million on a hit against 0.27 on a miss.
    const price = {
      id: "p",
      provider: "deepseek",
      model: "deepseek-flash",
      inputMicroUsdPerMillion: 270_000,
      outputMicroUsdPerMillion: 1_100_000,
      cacheReadMicroUsdPerMillion: 27_000,
      cacheWriteMicroUsdPerMillion: null,
    } as never;
    const fresh = costMicroUsd(price, {
      inputTokens: 1_000,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    const cached = costMicroUsd(price, {
      inputTokens: 1_000,
      outputTokens: 10,
      cacheReadTokens: 900,
      cacheWriteTokens: 0,
    });
    expect(fresh).not.toBeNull();
    expect(cached).not.toBeNull();
    expect(cached as number).toBeLessThan(fresh as number);
    // 100 fresh at 0.27 + 900 cached at 0.027 + 10 output at 1.10 = 27 + 24.3 + 11 = 62.3.
    expect(cached).toBe(62);
    // Without the cache read the same 1,000 input cost 270 + 11 = 281.
    expect(fresh).toBe(281);
  });
});
