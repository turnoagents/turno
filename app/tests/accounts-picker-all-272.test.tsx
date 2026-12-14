import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { ProviderPicker } from "@/components/accounts/provider-picker";
import i18n from "@/i18n";
import { markIdOf, type AccountProvider } from "@/lib/accounts/catalogue";
import { settleReactWork } from "./settle-react-work";

/**
 * #272 — "All" is one ordered list, not the featured group with its heading.
 *
 * The screen used to draw the groups in order, so the first visible block was "Main ones" and the
 * remaining providers looked absent until a scroll. The test pins the CEO's order, the count and
 * the absence of group headings in the all view.
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const provider = (vendor: string, label: string): AccountProvider => ({
  vendor,
  label,
  keyProvider: vendor,
  subscriptionProvider: null,
  keyUrl: null,
  perPersonKey: true,
  acceptsSubscription: false,
  available: true,
});

const PROVIDERS = [
  provider("actual", "Actual Computer"),
  provider("azure-foundry", "Azure Foundry"),
  provider("anthropic", "Claude / Anthropic"),
  provider("deepseek", "DeepSeek"),
  provider("gemini", "Gemini"),
  provider("groq", "Groq"),
  provider("lmstudio", "LM Studio"),
  provider("meta-ai", "Meta"),
  provider("ollama-cloud", "Ollama"),
  provider("openai", "ChatGPT / OpenAI"),
  provider("opencode-go", "OpenCode Go"),
  provider("openrouter", "OpenRouter"),
  provider("router", "Ramp Router"),
  provider("xai", "xAI"),
];

test("every provider the server lists has an official mark, not a generic tile", () => {
  const ids = [
    "openai-api",
    "lmstudio",
    "gemini",
    "zai",
    "kimi-coding",
    "kimi-coding-cn",
    "stepfun",
    "arcee",
    "gmi",
    "actual",
    "minimax",
    "anthropic",
    "alibaba",
    "alibaba-coding-plan",
    "minimax-cn",
    "deepseek",
    "xai",
    "nvidia",
    "ai-gateway",
    "opencode-zen",
    "opencode-go",
    "kilocode",
    "huggingface",
    "xiaomi",
    "tencent-tokenhub",
    "tencent-tokenplan",
    "ollama-cloud",
    "azure-foundry",
    "alibaba-cn",
    "alibaba-token-plan",
    "alibaba-token-plan-cn",
    "alibaba-coding-plan-cn",
    "commandcode",
    "commandcode-anthropic",
    "deepinfra",
    "fireworks",
    "meta-ai",
    "nebius-token-factory",
    "novita",
    "router",
    "upstage",
    "openrouter",
    "qwen",
    "kimi",
    "nous",
  ];
  for (const id of ids) expect(markIdOf(id)).not.toBeNull();
});

test("All is one list in the CEO's order, with the count and no group heading", () => {
  const view = render(
    <I18nextProvider i18n={i18n}>
      <ProviderPicker onPick={() => undefined} providers={PROVIDERS} />
    </I18nextProvider>,
  );
  fireEvent.click(view.getByText(/See all providers/));

  expect(view.getByText("14 providers")).toBeTruthy();
  expect(view.queryByRole("heading", { name: "Main ones" })).toBeNull();
  const rows = [
    ...view.getByTestId("all-providers").querySelectorAll("button b"),
  ].map((node) => node.textContent);
  expect(rows).toEqual([
    "ChatGPT / OpenAI",
    "Claude / Anthropic",
    "xAI",
    "Gemini (Google AI Studio)",
    "OpenCode Go",
    "DeepSeek",
    "Meta",
    "OpenRouter",
    "Ollama",
    "Actual Computer",
    "Azure Foundry",
    "Groq",
    "LM Studio",
    "Ramp Router",
  ]);
});
