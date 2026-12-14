import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createAccountModelCatalogue } from "../src/model-accounts/catalogue";
import type { ModelAccountStore } from "../src/model-accounts/store";
import { parseClientListing, parseListing } from "../src/model-catalogue";

type Row = Awaited<ReturnType<ModelAccountStore["list"]>>[number];
const NOW = Date.parse("2026-11-21T12:00:00Z");

/** #393: the picker shows the provider's own names, and the effort levels the model really takes. */
describe("parseListing reads the listing's own `name` (#393)", () => {
  const read = (data: unknown[]) => parseListing({ data }, NOW);

  test("a CommandCode `name` becomes the label, without ' (latest)'", () => {
    const [flash, pro] = read([
      {
        id: "deepseek/deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash (latest)",
      },
      { id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro (latest)" },
    ]);
    expect(flash?.label).toBe("DeepSeek V4.1 Flash");
    expect(pro?.label).toBe("DeepSeek V4 Pro");
  });

  test("'(exp)' becomes 'Exp' and a plain name is kept", () => {
    const [vision, fast] = read([
      {
        id: "deepseek/deepseek-v4-flash-vision-exp",
        name: "DeepSeek V4 Flash Vision (exp)",
      },
      { id: "deepseek/deepseek-v4-flash-fast", name: "DeepSeek V4 Flash Fast" },
    ]);
    expect(vision?.label).toBe("DeepSeek V4 Flash Vision Exp");
    expect(fast?.label).toBe("DeepSeek V4 Flash Fast");
  });

  test("display_name still wins, and a name that is only the id is not a label", () => {
    const [named, same] = read([
      { id: "a", display_name: "Given", name: "Other" },
      { id: "b", name: "b" },
    ]);
    expect(named?.label).toBe("Given");
    expect(same?.label).toBeUndefined();
  });

  test("Google's `models/…` name is the id, never a label", () => {
    const [gemini] = parseListing(
      { models: [{ name: "models/gemini-3-pro" }] },
      NOW,
    );
    expect(gemini).toMatchObject({ id: "gemini-3-pro" });
    expect(gemini?.label).toBeUndefined();
  });
});

describe("a CommandCode DeepSeek model inherits efforts from its sibling (#393)", () => {
  const commandCode = {
    id: "p-cc",
    ownerType: "person",
    ownerUserId: "person-1",
    provider: "commandcode",
    label: "Meu CommandCode",
    kind: "api_key",
    poolEntryId: "pool-cc",
    priority: 0,
    status: "ok",
    lastError: null,
    accountIdentifier: null,
    quotaSnapshot: null,
    quotaFetchedAt: null,
    createdAt: new Date(NOW),
  } as Row;

  const ids = [
    "deepseek/deepseek-v4-flash",
    "deepseek/deepseek-v4.1-flash",
    "deepseek/deepseek-v4.1-flash-fast",
    "deepseek/deepseek-v4.1-flash-ultrafast",
    "deepseek/deepseek-v4-flash-vision-exp",
  ];

  function subject(known: Record<string, string[]>) {
    return createAccountModelCatalogue({
      store: {
        async list() {
          return [commandCode];
        },
        strategies: async () => new Map(),
        setStrategy: async () => ({}),
      } as unknown as ModelAccountStore,
      proxyFor: async () => ({
        token: "t",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor: (vendor, id) =>
        vendor === "deepseek" && known[id] ? { efforts: known[id] } : undefined,
      fetch: (async () =>
        Response.json({
          data: ids.map((id, index) => ({
            id,
            created: 1_700_000_000 + index,
          })),
        })) as typeof fetch,
      now: () => NOW,
      refreshMs: 60_000,
    });
  }

  test("v4.1-flash, -fast and -ultrafast take v4-flash's low, high and max; max is the default", async () => {
    const models = await subject({
      "deepseek-v4-flash": ["low", "high", "max"],
    }).modelsFor({ actorId: "person-1", runnableOnly: true });
    const byId = new Map(models.map((model) => [model.id, model]));
    for (const id of ids)
      expect(byId.get(id)?.efforts).toEqual(["low", "high", "max"]);
    for (const id of ids) expect(byId.get(id)?.defaultEffort).toBe("max");
  });

  test("with no sibling known at all there is no thinking column, never a guessed max", async () => {
    const models = await subject({}).modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    const flash = models.find(
      (model) => model.id === "deepseek/deepseek-v4.1-flash",
    );
    expect(flash?.efforts).toBeUndefined();
    expect(flash?.defaultEffort).toBeUndefined();
  });
});

/** #393: CommandCode's client listing (`?view=client`) is the source of names, levels and order. */
describe("CommandCode's client listing (#393)", () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL("./fixtures/commandcode-client-models.json", import.meta.url),
      "utf8",
    ),
  ) as { data: { id: string; hidden?: boolean }[] };

  test("reads label, levels and the provider's own refresh time", () => {
    const read = parseClientListing(fixture, NOW);
    expect(read?.refreshAfterMs).toBe(900_000);
    const byId = new Map(read?.entries.map((entry) => [entry.id, entry]));
    expect(byId.get("deepseek/deepseek-v4.1-flash")).toMatchObject({
      label: "DeepSeek V4.1 Flash",
      efforts: ["off", "low", "high", "max"],
      authoritative: true,
    });
    expect(byId.get("deepseek/deepseek-v4-flash")?.efforts).toEqual([
      "off",
      "high",
      "max",
    ]);
    expect(byId.get("claude-opus-5-5")?.efforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    // `reasoningEfforts: null` is "takes none", which is not "unknown".
    expect(byId.get("claude-haiku-4-5-20251001")?.efforts).toEqual([]);
  });

  test("skips what the provider hides and keeps its order", () => {
    const read = parseClientListing(fixture, NOW);
    const hidden = fixture.data.filter((model) => model.hidden);
    expect(hidden.length).toBeGreaterThan(0);
    for (const model of hidden)
      expect(read?.entries.some((entry) => entry.id === model.id)).toBe(false);
    expect(
      read?.entries.every((entry) => typeof entry.order === "number"),
    ).toBe(true);
  });

  test("another schemaVersion, or the plain listing, is not read as a client listing", () => {
    expect(
      parseClientListing({ ...fixture, schemaVersion: 2 }, NOW),
    ).toBeUndefined();
    expect(parseClientListing({ data: [{ id: "a" }] }, NOW)).toBeUndefined();
  });

  const commandCode = {
    id: "p-cc",
    ownerType: "person",
    ownerUserId: "person-1",
    provider: "commandcode",
    label: "Meu CommandCode",
    kind: "api_key",
    poolEntryId: "pool-cc",
    priority: 0,
    status: "ok",
    lastError: null,
    accountIdentifier: null,
    quotaSnapshot: null,
    quotaFetchedAt: null,
    createdAt: new Date(NOW),
  } as Row;

  function subject(answer: (url: URL) => unknown, clock = { now: NOW }) {
    const urls: string[] = [];
    const catalogue = createAccountModelCatalogue({
      store: {
        async list() {
          return [commandCode];
        },
        strategies: async () => new Map(),
        setStrategy: async () => ({}),
      } as unknown as ModelAccountStore,
      proxyFor: async () => ({
        token: "t",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      // models.dev would say the opposite for these; the provider's own word must win.
      capabilitiesFor: (vendor) =>
        vendor === "deepseek" ? { efforts: ["low", "medium"] } : undefined,
      fetch: (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        urls.push(url.toString());
        return Response.json(answer(url));
      }) as typeof fetch,
      now: () => clock.now,
      refreshMs: 6 * 3_600_000,
    });
    return { catalogue, urls, clock };
  }

  test("asks for the client view and shows exactly what it says, DeepSeek defaulting to max", async () => {
    const { catalogue, urls } = subject(() => fixture);
    const models = await catalogue.modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    expect(urls[0]).toContain("view=client");
    const byId = new Map(models.map((model) => [model.id, model]));
    const flash = byId.get("deepseek/deepseek-v4.1-flash");
    expect(flash).toMatchObject({
      label: "DeepSeek V4.1 Flash",
      efforts: ["off", "low", "high", "max"],
      defaultEffort: "max",
    });
    expect(byId.get("deepseek/deepseek-v4-flash")?.efforts).toEqual([
      "off",
      "high",
      "max",
    ]);
    // No levels, no thinking column.
    expect(byId.get("claude-haiku-4-5-20251001")?.efforts).toBeUndefined();
    // Nothing the provider hides, and no "(latest)" anywhere.
    expect(models.some((model) => /latest/i.test(model.label))).toBe(false);
    for (const hidden of fixture.data.filter((model) => model.hidden))
      expect(byId.has(hidden.id)).toBe(false);
  });

  test("lists in the provider's order", async () => {
    const { catalogue } = subject(() => fixture);
    const models = await catalogue.modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    const first = parseClientListing(fixture, NOW)?.entries.sort(
      (a, b) => (a.order ?? 0) - (b.order ?? 0),
    )[0];
    expect(models[0]?.id).toBe(first?.id);
  });

  test("keeps the answer for the time the provider names, not the six-hour default", async () => {
    const { catalogue, urls, clock } = subject(() => fixture);
    const ask = () =>
      catalogue.modelsFor({ actorId: "person-1", runnableOnly: true });
    await ask();
    const first = urls.length; // one read per scope that lists the account
    clock.now += 600_000; // 10 min: still good
    await ask();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(urls).toHaveLength(first);
    clock.now += 400_000; // 16 min: past the 900 s it named
    await ask();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(urls.length).toBeGreaterThan(first);
  });

  test("an answer that is not the client schema falls back to the plain reading", async () => {
    const { catalogue } = subject(() => ({
      data: [
        {
          id: "deepseek/deepseek-v4.1-flash",
          name: "DeepSeek V4.1 Flash (latest)",
        },
      ],
    }));
    const models = await catalogue.modelsFor({
      actorId: "person-1",
      runnableOnly: true,
    });
    expect(models[0]).toMatchObject({ label: "DeepSeek V4.1 Flash" });
  });
});

/** #393: where a model's thinking levels come from, one test per source, and no list written in code. */
describe("the thinking levels have one source each (#393)", () => {
  const codex = {
    id: "p-codex",
    ownerType: "person",
    ownerUserId: "person-1",
    provider: "openai-codex",
    label: "ChatGPT",
    kind: "subscription",
    poolEntryId: "pool-codex",
    priority: 0,
    status: "ok",
    lastError: null,
    accountIdentifier: null,
    quotaSnapshot: null,
    quotaFetchedAt: null,
    createdAt: new Date(NOW),
  } as Row;
  const ask = (
    account: Row,
    listing: unknown,
    known: Record<string, string[]>,
  ) =>
    createAccountModelCatalogue({
      store: {
        async list() {
          return [account];
        },
        strategies: async () => new Map(),
        setStrategy: async () => ({}),
      } as unknown as ModelAccountStore,
      proxyFor: async () => ({
        token: "t",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      capabilitiesFor: (_vendor, id) =>
        known[id] ? { efforts: known[id] } : undefined,
      fetch: (async () => Response.json(listing)) as typeof fetch,
      now: () => NOW,
      refreshMs: 60_000,
    }).modelsFor({ actorId: "person-1", runnableOnly: true });

  test("a Codex plan's own supported_reasoning_levels win over models.dev", async () => {
    const models = await ask(
      codex,
      {
        models: [
          {
            slug: "gpt-6-sol",
            visibility: "list",
            supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
            default_reasoning_level: "high",
          },
        ],
      },
      { "gpt-6-sol": ["none", "low", "medium", "high", "xhigh", "max"] },
    );
    expect(models[0]).toMatchObject({
      efforts: ["low", "high"],
      defaultEffort: "high",
    });
  });

  test("with no level in the listing, models.dev's for the model's maker are used", async () => {
    const openai = { ...codex, provider: "openai-api", kind: "api_key" } as Row;
    const models = await ask(
      openai,
      { data: [{ id: "gpt-6-sol", created: 1_790_000_000 }] },
      { "gpt-6-sol": ["low", "medium", "high", "xhigh", "max"] },
    );
    expect(models[0]?.efforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  test("with no data at all the model has no effort column", async () => {
    const openai = { ...codex, provider: "openai-api", kind: "api_key" } as Row;
    const models = await ask(
      openai,
      { data: [{ id: "gpt-6-sol", created: 1_790_000_000 }] },
      {},
    );
    expect(models[0]?.efforts).toBeUndefined();
  });

  test("no fixed effort list is written in the catalogue code", () => {
    const files = [
      "../src/model-catalogue.ts",
      "../src/model-accounts/catalogue.ts",
      "../src/model-accounts/claude-plan-models.ts",
    ];
    const words = /["'](?:off|none|minimal|low|medium|high|xhigh|max)["']/g;
    for (const file of files) {
      const code = readFileSync(new URL(file, import.meta.url), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "")
        // The one table that ORDERS the spellings (EFFORT_ORDER); it lists none for a model.
        .replace(/export const EFFORT_ORDER = \[[\s\S]*?\] as const;/, "")
        // CLI fallback levels when models.dev is silent for Claude plan models (CEO, 13/12).
        .replace(/export const CLAUDE_CLI_EFFORTS = \[[\s\S]*?\];/, "");
      const literals = code.match(/\[[^[\]]*\]/g) ?? [];
      const fixed = literals.filter(
        (literal) => (literal.match(words) ?? []).length >= 2,
      );
      expect({ file, fixed }).toEqual({ file, fixed: [] });
    }
  });
});

describe("the client listing dates no model (#393)", () => {
  test("a model models.dev does not date is not sent to 'Older models' because a neighbour is dated", async () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL("./fixtures/commandcode-client-models.json", import.meta.url),
        "utf8",
      ),
    );
    const models = await createAccountModelCatalogue({
      store: {
        async list() {
          return [
            {
              id: "p-cc",
              ownerType: "person",
              ownerUserId: "person-1",
              provider: "commandcode",
              label: "Meu CommandCode",
              kind: "api_key",
              poolEntryId: "pool-cc",
              priority: 0,
              status: "ok",
              createdAt: new Date(NOW),
            },
          ];
        },
        strategies: async () => new Map(),
        setStrategy: async () => ({}),
      } as unknown as ModelAccountStore,
      proxyFor: async () => ({
        token: "t",
        baseUrlFor: (provider) => `http://proxy/p/${provider}/v1`,
      }),
      // models.dev dates exactly one model, a year ago.
      capabilitiesFor: (_vendor, id) =>
        id === "deepseek-v4-pro"
          ? { released: NOW / 1000 - 400 * 86_400 }
          : undefined,
      fetch: (async () => Response.json(fixture)) as typeof fetch,
      now: () => NOW,
      refreshMs: 60_000,
    }).modelsFor({ actorId: "person-1", runnableOnly: true });
    const flash = models.find(
      (model) => model.id === "deepseek/deepseek-v4.1-flash",
    );
    expect(flash?.tier).toBe("current");
    expect(models.every((model) => model.tier === "current")).toBe(true);
  });
});

describe("what is new and how a row is headed come from CommandCode (#393)", () => {
  const body = {
    schemaVersion: 1,
    refreshAfterSeconds: 900,
    data: [
      {
        id: "deepseek/deepseek-v4-flash",
        name: "DeepSeek V4 Flash",
        reasoningEfforts: ["high"],
        display: {
          label: "DeepSeek V4 Flash",
          group: "Open Source",
          order: 2,
          badge: null,
        },
      },
      {
        id: "deepseek/deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        reasoningEfforts: ["high"],
        display: {
          label: "DeepSeek V4.1 Flash",
          group: "Open Source",
          order: 5,
          badge: "new",
        },
      },
      {
        id: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        reasoningEfforts: null,
        display: {
          label: "Claude Opus 5.5",
          group: "Anthropic",
          order: 80,
          badge: "free",
        },
      },
    ],
  };

  async function read() {
    return createAccountModelCatalogue({
      store: {
        async list() {
          return [
            {
              id: "cc",
              ownerType: "person",
              ownerUserId: "person-1",
              provider: "commandcode",
              label: "CC",
              kind: "api_key",
              poolEntryId: "pool-cc",
              priority: 0,
              status: "ok",
              createdAt: new Date(NOW),
            },
          ];
        },
        strategies: async () => new Map(),
        setStrategy: async () => ({}),
      } as unknown as ModelAccountStore,
      proxyFor: async () => ({
        token: "t",
        baseUrlFor: (p) => `http://proxy/p/${p}/v1`,
      }),
      // models.dev dates only the OLDER DeepSeek, within the window: that must not make it "new".
      capabilitiesFor: (_v, id) =>
        id === "deepseek-v4-flash"
          ? { released: NOW / 1000 - 86_400 }
          : undefined,
      fetch: (async () => Response.json(body)) as typeof fetch,
      now: () => NOW,
      refreshMs: 60_000,
    }).modelsFor({ actorId: "person-1", runnableOnly: true });
  }

  test("'new' is display.badge, not a date models.dev gives one neighbour", async () => {
    const byId = new Map((await read()).map((model) => [model.id, model]));
    expect(byId.get("deepseek/deepseek-v4.1-flash")?.isNew).toBe(true);
    expect(byId.get("deepseek/deepseek-v4-flash")?.isNew).toBe(false);
    // Another badge ("free") is not "new".
    expect(byId.get("claude-opus-5-5")?.isNew).toBe(false);
  });

  test("carries the provider's own group and order to the picker", async () => {
    const byId = new Map((await read()).map((model) => [model.id, model]));
    expect(byId.get("deepseek/deepseek-v4.1-flash")).toMatchObject({
      group: "Open Source",
      order: 5,
    });
    expect(byId.get("claude-opus-5-5")).toMatchObject({
      group: "Anthropic",
      order: 80,
    });
  });
});
