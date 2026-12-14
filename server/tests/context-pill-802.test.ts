import { describe, expect, test } from "bun:test";
import { createConversationContextService } from "../src/conversation/context-state";
import {
  createConversationLogicRoutes,
  windowFromQuery,
} from "../src/conversation/routes";

/*
 * #802: the composer's context pill names the model's window from the catalogue (models.dev). The
 * usage route used to ignore it and fall back to the provider table (Claude Opus 400k) while the run
 * itself used the catalogue's 1M, so the pill and the run disagreed.
 */
function router() {
  return createConversationLogicRoutes({
    context: createConversationContextService(),
    resolveConversationMessages: async () => ({
      botId: "bot-802",
      messages: [{ id: "u1", role: "user", content: "Olá" }],
    }),
  });
}

const usage = async (query: string) => {
  const response = await router().fetch(
    new Request(
      `http://localhost/api/conversations/thread-802/context-usage?${query}`,
      { headers: { "x-openbot-user-id": "user-1" } },
    ),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as {
    windowTokens: number;
    modelDefaultWindowTokens: number;
  };
};

describe("context pill (#802)", () => {
  test("the catalogue's window wins over the provider table", async () => {
    const body = await usage(
      "provider=anthropic&model=claude-opus-5-5&modelWindow=1000000",
    );
    expect(body.modelDefaultWindowTokens).toBe(1_000_000);
    // #817: default conversation window caps at 200k while modelDefaultWindowTokens preserves the catalogue's 1M ceiling.
    expect(body.windowTokens).toBe(200_000);
  });

  test("without it, the provider table still answers", async () => {
    const body = await usage("provider=anthropic&model=claude-opus-5-5");
    expect(body.modelDefaultWindowTokens).toBe(400_000);
  });

  test("a nonsense window is ignored, never trusted", () => {
    expect(windowFromQuery(null)).toBeUndefined();
    expect(windowFromQuery("abc")).toBeUndefined();
    expect(windowFromQuery("100")).toBeUndefined();
    expect(windowFromQuery("99999999999")).toBeUndefined();
    expect(windowFromQuery("1.5e5")).toBe(150_000);
    expect(windowFromQuery("200000")).toBe(200_000);
  });
});
