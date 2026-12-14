/**
 * #434 — the roster answer (`/api/runtime/info`) without building the Bots' hands.
 *
 * THE CRITERION IS THAT NOTHING CHANGES. The runtime's handler reads four things per Bot (`name`,
 * `description`, `constructor.name`, `getCapabilities()`), so the mode that skips the expensive
 * loaders is only worth anything if what it produces is deep-equal to what the old path produces on
 * the same fixture. That is the first test, at the two sizes the measurement used.
 *
 * The second is the wiring: the light mode must be chosen by the route, and only for the route. A
 * run that skipped the hands would answer the person with a Bot that has none.
 */
import { describe, expect, test } from "bun:test";
import type { AbstractAgent } from "@copilotkit/runtime/v2";
import type { ActorAgentResolver } from "../src/agents/agent-resolver";
import type { AgentActor } from "../src/agents/profile-types";
import { buildAgents, createRequestAgents } from "../src/copilot";

/** The fixture: the same Bot, `count` times, at the two sizes the measurement used. */
const roster = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `bot-${index}`,
    name: `Bot ${index}`,
    type: "built_in" as const,
    systemPrompt: `You are Bot ${index}.`,
  }));

/**
 * What the runtime's `/info` handler reads of each Bot, and nothing else. This is the shape the
 * criterion is about: if the light mode changed anything the screen sees, it shows here.
 */
function rosterAnswer(agents: Record<string, AbstractAgent>) {
  return Object.fromEntries(
    Object.entries(agents).map(([name, agent]) => [
      name,
      {
        name,
        description: agent.description,
        className: agent.constructor.name,
        ...(agent.getCapabilities
          ? { capabilities: agent.getCapabilities() }
          : {}),
      },
    ]),
  );
}

const model = { provider: "openai" as const, defaultModel: "unused" };

describe("#434 the roster answer", () => {
  for (const size of [21, 101]) {
    test(`is deep-equal with ${size} Bots whether the hands are built or not`, async () => {
      // The old path, exactly as it was: every loader present, hands built.
      const whole = await buildAgents({
        agents: roster(size),
        model,
        apiKey: "synthetic-key",
        loadTools: async () => [],
        loadVendors: async () => [],
      });
      // The new path: the same fixture, the roster mode.
      const light = await buildAgents({
        agents: roster(size),
        model,
        apiKey: null,
        loadTools: async () => {
          throw new Error("the roster mode must not ask for a Bot's tools");
        },
        loadVendors: async () => {
          throw new Error("the roster mode must not read the vendors");
        },
        infoOnly: true,
      });
      expect(rosterAnswer(light)).toEqual(rosterAnswer(whole));
      expect(Object.keys(light)).toHaveLength(size);
    });
  }

  test("keeps the class the screen compares with a run's", async () => {
    const light = await buildAgents({
      agents: roster(2),
      model,
      apiKey: null,
      infoOnly: true,
    });
    for (const agent of Object.values(light)) {
      expect(agent.constructor.name).toBe("BuiltInAgentWithSaneHistory");
    }
  });

  test("a Bot that cannot answer is still the class that says so", async () => {
    const light = await buildAgents({
      agents: [
        {
          id: "gone",
          name: "Gone",
          type: "unavailable" as const,
          reason: "This Bot was deleted.",
        },
      ] as never,
      model,
      apiKey: null,
      infoOnly: true,
    });
    expect(light.gone?.constructor.name).toBe("UnavailableAgent");
    expect(light.gone?.description).toBe("Gone");
  });
});

/**
 * Which mode the factory asks for, by route: the runtime's own `/info` versus a run.
 *
 * This is the seam that makes the speed real, so it is pinned here rather than inferred from the
 * route's answer. The resolver is a recorder: what matters is the context it is handed.
 */
describe("#434 which route gets the roster answer", () => {
  const contexts: Array<{ infoOnly?: boolean; only?: string }> = [];
  const resolver: ActorAgentResolver = {
    resolveAgentsForActor: async (
      _actor: AgentActor,
      context?: { infoOnly?: boolean },
      onlyAgentId?: string,
    ) => {
      contexts.push({ infoOnly: context?.infoOnly, only: onlyAgentId });
      return {};
    },
    resolveAgentForActor: async () => {
      throw new Error("not used");
    },
  };
  const factory = createRequestAgents(
    async () => ({ id: "admin", role: "admin" }) as never,
    resolver,
  );

  test("the runtime's /info is the roster answer", async () => {
    contexts.length = 0;
    // Both addresses the handler is mounted at (#403), and a trailing slash.
    for (const path of [
      "/api/runtime/info",
      "/api/copilotkit/info",
      "/api/runtime/info/",
    ]) {
      await factory({ request: new Request(`http://openbot.test${path}`) });
    }
    expect(contexts).toEqual([
      { infoOnly: true, only: undefined },
      { infoOnly: true, only: undefined },
      { infoOnly: true, only: undefined },
    ]);
  });

  test("a run is never the roster answer", async () => {
    contexts.length = 0;
    await factory({
      request: new Request("http://openbot.test/api/runtime/agent/bot-1/run", {
        method: "POST",
      }),
    });
    expect(contexts[0]?.infoOnly).toBe(false);
    expect(contexts[0]?.only).toBe("bot-1");
  });
});
