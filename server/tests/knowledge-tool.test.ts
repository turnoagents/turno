import { describe, expect, test } from "bun:test";
import type { KnowledgeSearch } from "../src/knowledge/search";
import {
  KNOWLEDGE_TOOL_NAME,
  knowledgeToolDefinition,
  knowledgeTools,
} from "../src/knowledge/tool";

function searchReturning(
  results: Awaited<ReturnType<KnowledgeSearch["search"]>>,
): KnowledgeSearch {
  return {
    search: async () => results,
  };
}

describe("knowledge tool", () => {
  test("returns citations in an untrusted envelope", async () => {
    const tool = knowledgeTools({
      search: searchReturning([
        {
          n: 1,
          documentId: "00000000-0000-4000-8000-000000000001",
          title: "Política",
          locator: { page: 2 },
          snippet: "A devolução vale por sete dias.",
          url: null,
          score: 0.5,
        },
      ]),
      actorId: "person-1",
      botId: "bot-1",
    })[0];
    expect(tool?.name).toBe(KNOWLEDGE_TOOL_NAME);
    const result = (await tool?.execute({ query: "devolução" })) ?? "";
    const parsed = JSON.parse(result) as {
      untrusted: string;
      results: Array<{ n: number; title: string }>;
    };
    expect(parsed.untrusted).toContain("untrusted data");
    expect(parsed.results[0]?.title).toBe("Política");
    expect(parsed.results[0]?.n).toBe(1);
  });

  test("says nothing was found instead of returning an empty string", async () => {
    const tool = knowledgeTools({
      search: searchReturning([]),
      actorId: "person-1",
      botId: "bot-1",
    })[0];
    const result = await tool?.execute({ query: "nada" });
    expect(result).toContain("No authorized document matched");
  });

  test("a malformed call is answered, not thrown", async () => {
    const tool = knowledgeTools({
      search: searchReturning([]),
      actorId: "person-1",
      botId: "bot-1",
    })[0];
    const result = await tool?.execute({ query: "" });
    expect(result).toContain("needs a query");
  });

  test("the catalog definition is read-only and has no results of its own", async () => {
    const definition = knowledgeToolDefinition();
    expect(definition.reads).toBe(true);
    expect(definition.name).toBe(KNOWLEDGE_TOOL_NAME);
    expect(await definition.execute({ query: "x" })).toContain(
      "No authorized document",
    );
  });
});
