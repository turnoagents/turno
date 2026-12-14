import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { fileURLToPath } from "node:url";
import { LLMock } from "@copilotkit/aimock";
import { promptSection } from "@openbot/shared/bot-prompt";
import {
  brandPrompt,
  productName,
  setProductName,
} from "@openbot/shared/product-name";
import {
  buildAgents,
  type RegisteredAgent,
  type RuntimeModel,
  registeredAgentFromRow,
} from "../src/copilot";
import { createModelCatalogue } from "../src/model-catalogue";
import { loadTenantPackage } from "../src/tenant-package";

/*
 * BRAND-PT (#67), part 2: a Bot is told the platform's name from the package, not the upstream one.
 *
 * A Bot repeats what its prompt says, so "OpenBot asks the person before it happens" reached a
 * person who bought Turno as "I am OpenBot". The prompt is written once in the upstream name and
 * `brandPrompt` swaps it with the package's `product_name`, the value the app's `brandText` uses.
 * What the person wrote themselves is left as they wrote it.
 */

describe("brandPrompt", () => {
  test("the name as a word of the sentence is the package's", () => {
    expect(brandPrompt("OpenBot asks the person.", "Turno")).toBe(
      "Turno asks the person.",
    );
    expect(brandPrompt("a Bot in OpenBot. OpenBot's gate", "Turno")).toBe(
      "a Bot in Turno. Turno's gate",
    );
    expect(brandPrompt("the OpenBot desktop app", "Turno")).toBe(
      "the Turno desktop app",
    );
  });

  test("a package, variable, path or longer word is not a sentence and stays", () => {
    const technical =
      "@openbot/shared OPENBOT_EDITION openbot-agent-bot OpenBotRunner github.com/CopilotKit/OpenBot/issues OpenBot-1";
    expect(brandPrompt(technical, "Turno")).toBe(technical);
  });

  test("the upstream name leaves the text alone", () => {
    expect(brandPrompt("OpenBot asks.", "OpenBot")).toBe("OpenBot asks.");
  });

  test("a section the person wrote keeps their words; a platform section does not", () => {
    setProductName("Turno");
    try {
      expect(
        promptSection("person_instructions", "Use my OpenBot notes.", {
          asWritten: true,
        }),
      ).toEqual([
        "<person_instructions>\nUse my OpenBot notes.\n</person_instructions>",
      ]);
      expect(promptSection("asking", "OpenBot asks.")).toEqual([
        "<asking>\nTurno asks.\n</asking>",
      ]);
    } finally {
      setProductName("OpenBot");
    }
  });
});

describe("a built-in Bot's prompt on the personal package", () => {
  const llm = new LLMock();
  const wire: string[] = [];
  let recorder: ReturnType<typeof Bun.serve> | undefined;
  const original = {
    OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
    name: productName(),
  };

  beforeAll(async () => {
    const upstream = await llm.start();
    recorder = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = await request.text();
        if (body) wire.push(body);
        const url = new URL(request.url);
        const headers = new Headers(request.headers);
        headers.delete("host");
        return fetch(`${upstream}${url.pathname}${url.search}`, {
          method: request.method,
          headers,
          ...(body ? { body } : {}),
        });
      },
    });
    process.env.OPENAI_BASE_URL = `http://127.0.0.1:${recorder.port}`;
    llm.onMessage(/.*/, { content: "Answered." });
  });

  afterAll(async () => {
    if (original.OPENAI_BASE_URL === undefined)
      delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = original.OPENAI_BASE_URL;
    setProductName(original.name);
    recorder?.stop(true);
    await llm.stop();
  });

  beforeEach(() => {
    wire.length = 0;
  });

  async function promptSentFor(starter: RegisteredAgent, product: string) {
    setProductName(product);
    const model: RuntimeModel = { provider: "openai", defaultModel: "gpt-5.5" };
    const catalogue = createModelCatalogue({
      model,
      apiKey: async () => "synthetic-key",
      environment: {},
      fetch: (async () => new Response("{}", { status: 500 })) as typeof fetch,
    });
    const agents = await buildAgents({
      agents: [starter],
      model,
      apiKey: "synthetic-key",
      loadTools: async () => [],
      pickedModel: () => catalogue.choose(null),
    });
    const agent = agents[starter.id]?.clone();
    if (!agent) throw new Error("Bot missing");
    agent.setMessages([{ id: "q", role: "user", content: "Who are you?" }]);
    await agent.runAgent();
    return wire.join("\n");
  }

  test("says the package's name, and never the upstream one, from its title to its asking rules", async () => {
    const { agents } = await loadTenantPackage(
      fileURLToPath(new URL("../../examples/personal", import.meta.url)),
    );
    const row = agents.find((agent) => agent.id === "personal-assistant");
    if (!row) throw new Error("the personal package ships no starter");
    const starter = registeredAgentFromRow(row);
    if (!starter) throw new Error("the starter does not register");

    const sent = await promptSentFor(starter, "Turno");
    expect(sent).toContain("a Bot in Turno");
    expect(sent).toContain("Turno asks the person");
    expect(sent).not.toMatch(/(?<![\w@./:-])OpenBot(?![\w-])/);
  });
});
