import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bridgeEntryFrom,
  bridgeEnvFrom,
  superviseHermesBridge,
} from "../src/agents/hermes-bridge-process";

const CONFIGURED = {
  HERMES_BASE_URL: "http://hermes:8642",
  HERMES_API_KEY: "gateway-key",
  MANAGED_AGENT_TOKEN: "managed-token",
};

describe("the bridge's environment", () => {
  test("without a gateway there is no bridge", () => {
    expect(bridgeEnvFrom({}, 3001)).toBeUndefined();
  });

  test("with a gateway the bridge listens on loopback and calls back to this server", () => {
    expect(bridgeEnvFrom(CONFIGURED, 3001)).toEqual({
      HOST: "127.0.0.1",
      PORT: "47821",
      HERMES_BASE_URL: "http://hermes:8642",
      HERMES_API_KEY: "gateway-key",
      OPENBOT_AGENT_TOKEN: "managed-token",
      PLATFORM_RUNS_URL: "http://127.0.0.1:3001/api/hermes-runs",
      PLATFORM_RUNS_TOKEN: "managed-token",
      // The tools Hermes offers a Bot come through this: the server's own MCP route, proxied.
      PLATFORM_MCP_URL: "http://127.0.0.1:3001/api/mcp",
      MCP_PATH: "/mcp",
    });
  });

  test("a gateway with no token or no key refuses to start, and names what is missing", () => {
    expect(() =>
      bridgeEnvFrom({ ...CONFIGURED, MANAGED_AGENT_TOKEN: "" }, 3001),
    ).toThrow("MANAGED_AGENT_TOKEN");
    expect(() =>
      bridgeEnvFrom({ ...CONFIGURED, HERMES_API_KEY: " " }, 3001),
    ).toThrow("HERMES_API_KEY");
  });

  test("with the gateway in its own container the bridge listens on the stack's network", () => {
    const env = bridgeEnvFrom(
      { ...CONFIGURED, HERMES_BRIDGE_HOST: "server" },
      3001,
    );
    expect(env.HOST).toBe("0.0.0.0");
    expect(env.HERMES_BRIDGE_ALLOW_NETWORK).toBe("1");
    // The token is what stands between another container and this Bot's tools.
    expect(env.OPENBOT_AGENT_TOKEN).toBe("managed-token");
  });

  test("the profile home follows the bridge's environment when the server has one", () => {
    const env = bridgeEnvFrom(
      { ...CONFIGURED, HERMES_PROFILES_HOME: "/opt/data" },
      3001,
    );
    expect(env.HERMES_PROFILES_HOME).toBe("/opt/data");
  });

  test("the entry is the bridge's source, found from the server's source folder", () => {
    expect(bridgeEntryFrom("/app/server/src")).toBe(
      "/app/agent-hermes/src/index.ts",
    );
  });
});

describe("supervising the bridge", () => {
  test("a bridge that exits is started again, with the delay growing", async () => {
    const logs: Record<string, unknown>[] = [];
    let starts = 0;
    const supervisor = superviseHermesBridge({
      entry: "unused",
      env: {},
      log: (line) => logs.push(line),
      restartBaseMs: 5,
      restartMaxMs: 20,
      start: () => {
        starts += 1;
        return { exited: Promise.resolve(1), kill() {} };
      },
    });
    for (let attempt = 0; attempt < 200 && starts < 4; attempt += 1)
      await new Promise((resolve) => setTimeout(resolve, 5));
    await supervisor.stop();
    expect(starts).toBeGreaterThanOrEqual(4);
    const delays = logs.map((line) => line.restartInMs as number);
    expect(delays.slice(0, 3)).toEqual([5, 10, 20]);
  });

  test("stop kills the running bridge and nothing starts again", async () => {
    let killed = false;
    let starts = 0;
    let finish: (code: number) => void = () => {};
    const supervisor = superviseHermesBridge({
      entry: "unused",
      env: {},
      log: () => {},
      restartBaseMs: 5,
      start: () => {
        starts += 1;
        return {
          exited: new Promise<number>((resolve) => {
            finish = resolve;
          }),
          kill() {
            killed = true;
            finish(137);
          },
        };
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    await supervisor.stop();
    expect(killed).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(starts).toBe(1);
  });

  test("a real bridge process stopped by the supervisor exits and is not restarted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vL1c4-bridge-"));
    const entry = join(dir, "sleep.ts");
    writeFileSync(entry, "setInterval(() => {}, 1000);\n");
    const supervisor = superviseHermesBridge({
      entry,
      env: { PATH: process.env.PATH ?? "" },
      log: () => {},
      restartBaseMs: 5,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const started = Date.now();
    await supervisor.stop();
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

test("the bridge is given the profiles home, so it can read each profile's gateway key", () => {
  const env = bridgeEnvFrom(
    { ...CONFIGURED, HERMES_PROFILES_HOME: "/opt/data" },
    3001,
  );
  expect(env?.HERMES_PROFILES_HOME).toBe("/opt/data");
  expect(bridgeEnvFrom(CONFIGURED, 3001)?.HERMES_PROFILES_HOME).toBeUndefined();
});
