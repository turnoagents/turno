import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import {
  createHermesProfileProvisioner,
  profileNameFor,
} from "../src/agents/hermes-profiles";

/*
 * A Bot's panel model in its Hermes profile: the primary name through its own route, and the `auto`
 * fallback chain through each entry's own route. The keys go only to the 0600 .env; the config refers
 * to them by name and holds no key.
 */

const COMPANY_KEY = "company-key-0123456789-abcdefghijkl";
const PRIMARY_TOKEN = "primary-token-0123456789-abcdefgh";
const FALLBACK_ONE = "fallback-one-token-0123456789-abcd";
const FALLBACK_TWO = "fallback-two-token-0123456789-abcd";

function provisionerFor(home: string) {
  return createHermesProfileProvisioner({
    home,
    model: {
      provider: "openai",
      defaultModel: "gpt-default",
      baseUrl: "https://api.openai.com/v1",
    },
    mcpToken: "mcp-token-0123456789-abcdefgh",
    disabledToolsets: [],
    resolveApiKey: async () => COMPANY_KEY,
  });
}

function read(home: string, botId: string, file: string) {
  return readFileSync(
    join(home, "profiles", profileNameFor(botId), file),
    "utf8",
  );
}

describe("a Bot's panel model in its Hermes profile", () => {
  test("a primary name with no route uses the deployment's key and the chosen name", async () => {
    const home = mkdtempSync(join(tmpdir(), "openbot-agent-model-"));
    try {
      await provisionerFor(home).sync([
        {
          id: "plain",
          name: "Plain",
          endpoint: "http://127.0.0.1:47822/ag-ui",
          defaultModel: "gpt-agent",
        },
      ]);
      const config = parse(read(home, "plain", "config.yaml"));
      expect(config.model.default).toBe("gpt-agent");
      expect(config.model.provider).toBe("openai");
      expect(read(home, "plain", ".env")).toContain(COMPANY_KEY);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("the primary model's effort is a per-model override, and clearing it removes the entry", async () => {
    const home = mkdtempSync(join(tmpdir(), "openbot-agent-model-"));
    try {
      const provisioner = provisionerFor(home);
      await provisioner.sync([
        {
          id: "primary-effort",
          name: "Primary effort",
          endpoint: "http://127.0.0.1:47824/ag-ui",
          defaultModel: "gpt-agent",
          reasoningEffort: "high",
        },
      ]);
      const config = parse(read(home, "primary-effort", "config.yaml"));
      expect(config.agent.reasoning_overrides).toEqual({ "gpt-agent": "high" });

      await provisioner.sync([
        {
          id: "primary-effort",
          name: "Primary effort",
          endpoint: "http://127.0.0.1:47824/ag-ui",
          defaultModel: "gpt-agent",
        },
      ]);
      const cleared = parse(read(home, "primary-effort", "config.yaml"));
      expect(cleared.agent.reasoning_overrides ?? {}).not.toHaveProperty(
        "gpt-agent",
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a primary on another provider goes through its own route, and its key stays in the .env", async () => {
    const home = mkdtempSync(join(tmpdir(), "openbot-agent-model-"));
    try {
      await provisionerFor(home).sync([
        {
          id: "routed",
          name: "Routed",
          endpoint: "http://127.0.0.1:47821/ag-ui",
          model: {
            provider: "anthropic",
            baseUrl:
              "http://127.0.0.1:4711/p/anthropic/a/acc-entry/b/routed/v1",
            apiKey: PRIMARY_TOKEN,
          },
          defaultModel: "claude-x",
        },
      ]);
      const config = parse(read(home, "routed", "config.yaml"));
      expect(config.model.provider).toBe("anthropic");
      expect(config.model.default).toBe("claude-x");
      expect(config.model.base_url).toBe(
        "http://127.0.0.1:4711/p/anthropic/a/acc-entry/b/routed/v1",
      );
      const env = read(home, "routed", ".env");
      expect(env).toContain(PRIMARY_TOKEN);
      expect(env).not.toContain(COMPANY_KEY);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("an auto fallback chain is written in order, each key by name, and the keys sit in the 0600 .env", async () => {
    const home = mkdtempSync(join(tmpdir(), "openbot-agent-model-"));
    try {
      await provisionerFor(home).sync([
        {
          id: "chain",
          name: "Chain",
          endpoint: "http://127.0.0.1:47823/ag-ui",
          fallback: [
            {
              provider: "openai",
              model: "gpt-b",
              baseUrl: "http://127.0.0.1:4711/p/openai-api/a/e1/b/chain/v1",
              apiKey: FALLBACK_ONE,
            },
            {
              provider: "anthropic",
              model: "claude-x",
              baseUrl: "http://127.0.0.1:4711/p/anthropic/b/chain/v1",
              apiKey: FALLBACK_TWO,
            },
          ],
        },
      ]);
      const config = parse(read(home, "chain", "config.yaml"));
      expect(config.fallback_model).toEqual([
        {
          provider: "openai",
          model: "gpt-b",
          base_url: "http://127.0.0.1:4711/p/openai-api/a/e1/b/chain/v1",
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder Hermes expands from the .env
          api_key: "${OPENBOT_FALLBACK_KEY_1}",
        },
        {
          provider: "anthropic",
          model: "claude-x",
          base_url: "http://127.0.0.1:4711/p/anthropic/b/chain/v1",
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder Hermes expands from the .env
          api_key: "${OPENBOT_FALLBACK_KEY_2}",
        },
      ]);
      const raw = read(home, "chain", "config.yaml");
      expect(raw).not.toContain(FALLBACK_ONE);
      expect(raw).not.toContain(FALLBACK_TWO);
      const env = read(home, "chain", ".env");
      expect(env).toContain(`OPENBOT_FALLBACK_KEY_1=${FALLBACK_ONE}`);
      expect(env).toContain(`OPENBOT_FALLBACK_KEY_2=${FALLBACK_TWO}`);
      expect(
        statSync(join(home, "profiles", profileNameFor("chain"), ".env")).mode &
          0o777,
      ).toBe(0o600);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("each backup's effort is bound to its route and model", async () => {
    const home = mkdtempSync(join(tmpdir(), "openbot-agent-model-"));
    try {
      const provisioner = provisionerFor(home);
      await provisioner.sync([
        {
          id: "chain",
          name: "Chain",
          endpoint: "http://127.0.0.1:47823/ag-ui",
          fallback: [
            {
              provider: "openai",
              model: "gpt-b",
              baseUrl: "http://127.0.0.1:4711/p/openai-api/b/chain/v1",
              apiKey: FALLBACK_ONE,
              effort: "high",
            },
            {
              provider: "anthropic",
              model: "claude-x",
              baseUrl: "http://127.0.0.1:4711/p/anthropic/b/chain/v1",
              apiKey: FALLBACK_TWO,
            },
          ],
        },
      ]);
      const config = parse(read(home, "chain", "config.yaml"));
      expect(config.agent.openbot_fallback_reasoning).toEqual({
        "http://127.0.0.1:4711/p/openai-api/b/chain/v1": { "gpt-b": "high" },
        "http://127.0.0.1:4711/p/anthropic/b/chain/v1": { "claude-x": null },
      });
      expect(config.fallback_model[0]).not.toHaveProperty("reasoning_effort");

      // Naming no effort for the same model returns it to its own default on the next sync.
      await provisioner.sync([
        {
          id: "chain",
          name: "Chain",
          endpoint: "http://127.0.0.1:47823/ag-ui",
          fallback: [
            {
              provider: "openai",
              model: "gpt-b",
              baseUrl: "http://127.0.0.1:4711/p/openai-api/b/chain/v1",
              apiKey: FALLBACK_ONE,
            },
          ],
        },
      ]);
      const cleared = parse(read(home, "chain", "config.yaml"));
      expect(cleared.agent.openbot_fallback_reasoning).toEqual({
        "http://127.0.0.1:4711/p/openai-api/b/chain/v1": { "gpt-b": null },
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("same model stores each route's effort independently", async () => {
    const home = mkdtempSync(join(tmpdir(), "openbot-routes-"));
    try {
      const provisioner = provisionerFor(home);
      const route = (id: string) =>
        `http://127.0.0.1:4711/p/openai/a/${id}/b/chain/v1`;
      await provisioner.sync([
        {
          id: "chain",
          name: "Chain",
          endpoint: "http://127.0.0.1:47823/ag-ui",
          fallback: [
            {
              provider: "openai",
              model: "gpt-b",
              baseUrl: route("one"),
              apiKey: FALLBACK_ONE,
              effort: "low",
            },
            {
              provider: "openai",
              model: "gpt-b",
              baseUrl: route("two"),
              apiKey: FALLBACK_TWO,
              effort: "high",
            },
            {
              provider: "openai",
              model: "gpt-b",
              baseUrl: route("three"),
              apiKey: FALLBACK_TWO,
              effort: "medium",
            },
          ],
        },
      ]);
      const config = parse(read(home, "chain", "config.yaml"));
      expect(config.agent.openbot_fallback_reasoning).toEqual({
        [route("one")]: { "gpt-b": "low" },
        [route("two")]: { "gpt-b": "high" },
        [route("three")]: { "gpt-b": "medium" },
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a chain with no entries removes the fallback from the config and its keys from the .env", async () => {
    const home = mkdtempSync(join(tmpdir(), "openbot-agent-model-"));
    try {
      const provisioner = provisionerFor(home);
      await provisioner.sync([
        {
          id: "chain",
          name: "Chain",
          endpoint: "http://127.0.0.1:47823/ag-ui",
          fallback: [
            {
              provider: "openai",
              model: "gpt-b",
              baseUrl: "http://127.0.0.1:4711/p/openai-api/b/chain/v1",
              apiKey: FALLBACK_ONE,
            },
          ],
        },
      ]);
      expect(read(home, "chain", ".env")).toContain("OPENBOT_FALLBACK_KEY_1=");
      // An `ask` policy, or a cleared list, passes no fallback: Hermes must not switch on its own.
      await provisioner.sync([
        {
          id: "chain",
          name: "Chain",
          endpoint: "http://127.0.0.1:47823/ag-ui",
        },
      ]);
      const config = parse(read(home, "chain", "config.yaml"));
      expect(config.fallback_model).toBeUndefined();
      expect(read(home, "chain", ".env")).not.toContain(
        "OPENBOT_FALLBACK_KEY_",
      );
      expect(read(home, "chain", ".env")).not.toContain(FALLBACK_ONE);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
