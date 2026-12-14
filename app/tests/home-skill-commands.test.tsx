import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  agentPluginsQueryOptions,
  pluginKeys,
  skillsForBotsQueryOptions,
} from "@/lib/plugins/queries";
import {
  useAnyBotSkillCommands,
  useSkillCommands,
} from "@/lib/plugins/skill-commands";

/**
 * The home page's `/` menu: every skill any of the person's Bots offers, by name, and a message that
 * runs one goes to a Bot that has it.
 */

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

const standup = {
  slug: "standup",
  title: "Standup notes",
  summary: "Turns yesterday's work into a standup update",
  instructions: "Summarise yesterday.",
};

/** The one answer the menu now reads, keyed by the ids it was asked about (#435). */
function wrapper(
  skills: Record<string, (typeof standup)[]>,
  ids: readonly string[] = Object.keys(skills),
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(pluginKeys.skillsForBots([...ids].sort()), skills);
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe("useAnyBotSkillCommands", () => {
  test("a Bot's own / menu reads its skills from the one-request route, not its grants", () => {
    const { result } = renderHook(() => useSkillCommands("ada"), {
      wrapper: wrapper({ ada: [standup] }, ["ada"]),
    });
    expect(result.current).toEqual([
      {
        id: "standup",
        name: "Standup notes",
        description: "Turns yesterday's work into a standup update",
        kind: "chip",
      },
    ]);
    const grants = agentPluginsQueryOptions("ada");
    expect(grants.refetchInterval).toBeUndefined();
    expect(grants.staleTime).toBe(60_000);
  });

  test("lists each skill once, by name, and knows which agents offer it", () => {
    const { result } = renderHook(
      () => useAnyBotSkillCommands(["ada", "grace", "linus"]),
      {
        wrapper: wrapper({ ada: [standup], linus: [standup] }, [
          "ada",
          "grace",
          "linus",
        ]),
      },
    );
    expect(result.current.commands).toEqual([
      {
        id: "standup",
        name: "Standup notes",
        description: "Turns yesterday's work into a standup update",
        kind: "chip",
      },
    ]);
    expect(result.current.botsFor("standup")).toEqual(["ada", "linus"]);
    expect(result.current.botsFor("gone")).toEqual([]);
  });

  /*
   * THE POINT OF #435: twenty Bots are one request, not twenty. The home screen used to fan out
   * over `/api/plugins/for/:agentId`, each polling every 15 s, so this test fails if somebody goes
   * back to a query per Bot.
   */
  test("one request serves every Bot, and it is not polled", async () => {
    const ids = Array.from({ length: 20 }, (_, index) => `agent-${index}`);
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://localhost/");
        calls.push(url.pathname + url.search);
        return new Response(JSON.stringify({ "agent-0": [standup] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      { preconnect: original.preconnect },
    );
    try {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const { result } = renderHook(() => useAnyBotSkillCommands(ids), {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      });
      await waitFor(() => {
        if (result.current.commands.length === 0) throw new Error("not yet");
      });
      expect(calls.length).toBe(1);
      expect(calls[0]).toContain("/api/plugins/skills-for-bots?ids=");
      // No interval: the menu is refetched when its plugins are invalidated, not on a timer.
      expect(skillsForBotsQueryOptions(ids).refetchInterval).toBeUndefined();
      expect(skillsForBotsQueryOptions(ids).staleTime).toBe(60_000);
    } finally {
      globalThis.fetch = original;
    }
  });
});
