import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { agentProfilePath } from "@/lib/copilot/handoff-tool";
import {
  offersHermesLearning,
  offersMemory,
  useOffersHermesLearning,
} from "@/lib/deployment/queries";
import { hermesMemoriesQueryOptions } from "@/lib/learning/hermes";
import { settleReactWork } from "./settle-react-work";

/**
 * #377, D04 and D05 — the two requests made on pages that had nothing to ask.
 *
 * D04: `/channel/new` is a page, not a conversation. Reading its last segment as a channel id asked
 * the server for `GET /api/channels/new`, a 404 in the console of every direct visit.
 *
 * D05: a Bot's Hermes memories are served only where the deployment runs Hermes learning
 * (`learning: "hermes"`), which is the flag the Agent tab now gates the read on.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

describe("channel id from the path (#377, D04)", () => {
  test("a conversation's path names its channel", () => {
    expect(agentProfilePath("/channel/channel_abc123")).toBe("channel_abc123");
    expect(agentProfilePath("/channel/channel_abc123/")).toBe("channel_abc123");
  });

  test("a new conversation names no channel, so nothing is fetched for it", () => {
    expect(agentProfilePath("/channel/new")).toBeUndefined();
    expect(agentProfilePath("/channel/new?agent=bot_1")).toBeUndefined();
  });

  test("a group conversation is not read as a Bot's channel", () => {
    expect(agentProfilePath("/group/group_1")).toBeUndefined();
  });

  test("every other page names no channel", () => {
    for (const path of ["/", "/routines", "/bots/bot_1", "/knowledge/memory"]) {
      expect(agentProfilePath(path)).toBeUndefined();
    }
  });
});

describe("the Hermes read follows the deployment (#377, D05)", () => {
  test("only a deployment that runs Hermes offers its memories", () => {
    expect(offersHermesLearning({ learning: "hermes" })).toBe(true);
    expect(offersHermesLearning({ learning: "off" })).toBe(false);
    // An older server that never announced the field: the route is not there either.
    expect(offersHermesLearning({})).toBe(false);
    expect(offersHermesLearning(undefined)).toBe(false);
  });

  test("the memories row follows Hermes, not the memory database", () => {
    const team = { edition: "team" as const, learning: "off" as const };
    expect(offersMemory(team)).toBe(true);
    expect(offersHermesLearning(team)).toBe(false);

    const withHermes = {
      edition: "team" as const,
      learning: "hermes" as const,
    };
    expect(offersHermesLearning(withHermes)).toBe(true);
  });

  /*
   * WHAT `AgentProfile` DOES WITH THE ANSWER, drawn without the whole profile: the same hook, the
   * same query and the same `enabled`. The defect was the gate — `enabled: memory` asked for Hermes
   * memories wherever the memory database existed — so the gate is what this renders.
   */
  function MemoriesGate() {
    const hermes = useOffersHermesLearning();
    useQuery({ ...hermesMemoriesQueryOptions("bot_1"), enabled: hermes });
    return <p data-testid="gate">{hermes ? "hermes" : "off"}</p>;
  }

  function serve(capabilities: { learning: "hermes" | "off" }) {
    const requested: string[] = [];
    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.split("?")[0] === "/api/capabilities")
        return Response.json({
          edition: "team",
          intelligence: false,
          learning: capabilities.learning,
        });
      if (url.includes("/api/learning/hermes"))
        return Response.json({ memories: [] });
      return Response.json({});
    }) as typeof fetch;
    return { requested };
  }

  function draw() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={client}>
        <MemoriesGate />
      </QueryClientProvider>,
    );
  }

  test("without Hermes, the screen asks for no Hermes memories", async () => {
    const { requested } = serve({ learning: "off" });
    const view = draw();
    await waitFor(() =>
      expect(view.getByTestId("gate").textContent).toBe("off"),
    );
    await settleReactWork();

    expect(requested.some((url) => url.includes("/api/learning/hermes"))).toBe(
      false,
    );
  });

  test("with Hermes, the same screen asks for them", async () => {
    const { requested } = serve({ learning: "hermes" });
    const view = draw();
    await waitFor(() =>
      expect(view.getByTestId("gate").textContent).toBe("hermes"),
    );
    await settleReactWork();

    expect(requested.some((url) => url.includes("/api/learning/hermes"))).toBe(
      true,
    );
  });
});
