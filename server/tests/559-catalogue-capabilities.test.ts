import { describe, expect, test } from "bun:test";
import { createModelCatalogue } from "../src/model-catalogue";

/*
 * #559: `/api/models` waited 18.9 s in production. The listing was ready, but `refresh` awaited
 * the capability catalogue (models.dev) too, whose timeout is 20 s. A slow mirror may fill labels
 * behind the answer; it must not hold the answer.
 */
describe("a slow capability mirror does not hold the listing (#559)", () => {
  test("the first read answers with the listing while models.dev is still running", async () => {
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-6-astra" },
      apiKey: async () => "sk-proj-not-a-real-key-0123456789",
      environment: {},
      capabilitiesUrl: "https://models.dev/api.json",
      fetch: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("models.dev")) {
          await Bun.sleep(700);
          return Response.json({
            openai: {
              models: { "gpt-6-astra": { name: "GPT-6 Astra" } },
            },
          });
        }
        return Response.json({
          object: "list",
          data: [
            { id: "gpt-6-astra", object: "model", created: 1 },
            { id: "gpt-6-luna", object: "model", created: 2 },
          ],
        });
      }) as typeof fetch,
    });

    const started = performance.now();
    const read = await catalogue.read();
    const elapsed = performance.now() - started;

    expect(elapsed).toBeLessThan(600);
    expect(read.models.map((model) => model.id)).toContain("gpt-6-astra");
    // Let the mirror finish so the process does not keep a pending read.
    await Bun.sleep(250);
  });
});
