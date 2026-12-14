import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AccountProvider,
  accountName,
  accountState,
  canKey,
  canSubscribe,
  FEATURED,
  featured,
  groupByVendor,
  groupOf,
  isRegional,
  type ModelAccount,
  markIdOf,
  nextAccountLabel,
  pickable,
  regionalCount,
  usable,
} from "@/lib/accounts/catalogue";

const marks = join(import.meta.dir, "../../shared/marks");

const provider = (
  vendor: string,
  extra: Partial<AccountProvider> = {},
): AccountProvider => ({
  vendor,
  label: vendor,
  keyProvider: vendor,
  subscriptionProvider: null,
  keyUrl: null,
  perPersonKey: true,
  acceptsSubscription: false,
  available: true,
  ...extra,
});

const account = (extra: Partial<ModelAccount>): ModelAccount => ({
  id: "a",
  provider: "openrouter",
  vendor: "openrouter",
  label: "Main account",
  kind: "api_key",
  priority: 0,
  status: "ok",
  pausedUntil: null,
  lastError: null,
  accountIdentifier: null,
  ...extra,
});

test("the featured vendors are in the CEO's order and each has its mark file", () => {
  // CEO's order (17/11, #272): ChatGPT, Claude, xAI, Gemini, OpenCode, DeepSeek, Meta, OpenRouter, Ollama.
  expect(FEATURED.map((item) => item.id)).toEqual([
    "openai",
    "anthropic",
    "xai",
    "gemini",
    "opencode-go",
    "deepseek",
    "meta-ai",
    "openrouter",
    "ollama-cloud",
  ]);
  for (const item of FEATURED) {
    const mark = markIdOf(item.id);
    expect(mark).not.toBeNull();
    expect(existsSync(join(marks, `${mark}.svg`))).toBe(true);
  }
});

test("every mark the catalogue points at exists, carries a title, and is documented", () => {
  const readme = readFileSync(join(marks, "README.md"), "utf8");
  const seen = new Set<string>();
  for (const id of [
    "openai",
    "anthropic",
    "gemini",
    "xai",
    "openrouter",
    "deepseek",
    "opencode-go",
    "opencode-zen",
    "zai",
    "kimi-coding",
    "minimax",
    "alibaba",
    "alibaba-coding-plan",
    "arcee",
    "meta-ai",
    "upstage",
    "xiaomi",
    "stepfun",
    "ai-gateway",
    "huggingface",
    "deepinfra",
    "fireworks",
    "novita",
    "nebius-token-factory",
    "nvidia",
    "gmi",
    "ollama-cloud",
    "kilocode",
    "commandcode",
    "tencent-tokenhub",
  ]) {
    const mark = markIdOf(id);
    expect(mark).not.toBeNull();
    if (!mark || seen.has(mark)) continue;
    seen.add(mark);
    const file = join(marks, `${mark}.svg`);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toContain("<title");
    // Vendored marks other than the older ones say where they came from.
    if (!["openai", "claude", "xai"].includes(mark))
      expect(readme).toContain(`\`${mark}.svg\``);
  }
  // Ramp Router and Actual Computer now ship their own official art (#272, shared/marks/README.md).
  expect(markIdOf("router")).toBe("router");
});

test("regional providers and ones that cannot be tested stay out until asked", () => {
  const list = [
    provider("openrouter"),
    provider("kimi-coding"),
    provider("kimi-coding-cn"),
    provider("lmstudio", { available: false }),
  ];
  expect(isRegional("kimi-coding-cn")).toBe(true);
  expect(pickable(list, { regional: false }).map((p) => p.vendor)).toEqual([
    "openrouter",
    "kimi-coding",
  ]);
  expect(pickable(list, { regional: true }).map((p) => p.vendor)).toEqual([
    "openrouter",
    "kimi-coding",
    "kimi-coding-cn",
  ]);
  expect(regionalCount(list)).toBe(1);
  expect(featured(list).map((p) => p.vendor)).toEqual(["openrouter"]);
});

test("a vendor is usable by key or by plan, and the plan shows only where the server gives one", () => {
  const chatgpt = provider("openai", {
    keyProvider: "openai-api",
    subscriptionProvider: "openai-codex",
    acceptsSubscription: true,
  });
  const claude = provider("anthropic");
  const planOnly = provider("solo", {
    keyProvider: null,
    subscriptionProvider: "solo-oauth",
    acceptsSubscription: true,
    available: false,
  });
  expect(canSubscribe(chatgpt)).toBe(true);
  expect(canKey(chatgpt)).toBe(true);
  expect(canSubscribe(claude)).toBe(false);
  expect(canKey(claude)).toBe(true);
  expect(canSubscribe(planOnly)).toBe(true);
  expect(canKey(planOnly)).toBe(false);
  expect(usable(planOnly)).toBe(true);
  expect(usable(provider("lmstudio", { available: false }))).toBe(false);
});

test("the closed status set reads as the words the screens use, and an unknown one needs attention", () => {
  expect(accountState(account({ status: "ok" }))).toBe("ok");
  expect(accountState(account({ status: "paused" }))).toBe("paused");
  expect(accountState(account({ status: "no_balance" }))).toBe("no-balance");
  expect(accountState(account({ status: "invalid" }))).toBe("check");
  expect(accountState(account({ status: "reconnect" }))).toBe("reconnect");
  expect(accountState(account({ status: "something-new" }))).toBe("check");
});

test("a plan account is named by its e-mail until somebody names it, a key account by the name it was given", () => {
  expect(accountName(account({}))).toBe("Main account");
  // A name the person chose wins over the e-mail (#129); the app's own default does not.
  expect(
    accountName(
      account({
        kind: "subscription",
        accountIdentifier: "a@b.c",
        label: "Trabalho",
      }),
    ),
  ).toBe("Trabalho");
  expect(
    accountName(account({ kind: "subscription", accountIdentifier: "a@b.c" })),
  ).toBe("a@b.c");
});

test("a new account is called by its place in the queue, not 'Main'", () => {
  /*
   * Every account used to arrive as "Main account", so two of them read the same. The default is
   * the next number for this provider instead, and the screen translates it — the function only
   * decides the number.
   */
  const t = ((key: string, options?: Record<string, unknown>) =>
    key.replace("{{number}}", String(options?.number))) as never;
  expect(nextAccountLabel(t, 0)).toBe("Account 1");
  expect(nextAccountLabel(t, 1)).toBe("Account 2");
  expect(nextAccountLabel(t, 4)).toBe("Account 5");
});

test("a vendor's key and plan accounts share one card, each in its own queue", () => {
  const groups = groupByVendor([
    account({ id: "1", provider: "openai-api", vendor: "openai", priority: 1 }),
    account({
      id: "2",
      provider: "openai-codex",
      vendor: "openai",
      kind: "subscription",
      priority: 0,
    }),
    account({ id: "3", provider: "openai-api", vendor: "openai", priority: 0 }),
    account({ id: "4" }),
  ]);
  expect(groups.map((group) => group.vendor)).toEqual(["openai", "openrouter"]);
  const openai = groups[0]?.pools ?? [];
  expect(openai.map((pool) => pool.provider)).toEqual([
    "openai-api",
    "openai-codex",
  ]);
  expect(openai[0]?.accounts.map((item) => item.id)).toEqual(["3", "1"]);
});

test("providers land in the groups the product named", () => {
  expect(groupOf("openai")).toBe("main");
  expect(groupOf("xai")).toBe("main"); // #129: with the plans people know by name
  expect(groupOf("fireworks")).toBe("gateways");
  expect(groupOf("opencode-zen")).toBe("code");
});
