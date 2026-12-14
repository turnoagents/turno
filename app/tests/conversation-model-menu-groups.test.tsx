import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ModelPick } from "@/lib/models/effort";
import type { ModelCatalogue } from "@/lib/models/queries";
import { settleReactWork } from "./settle-react-work";

// See `conversation-model-menu.test.tsx`: the marks are stubbed so the neutral fallback draws.
mock.module("@/lib/marks", () => ({ markFor: () => null }));
const { ConversationModelMenu } = await import(
  "@/components/channels/conversation-model-menu"
);

const account = { id: "gw", label: "Company gateway", via: "key" as const };
const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "gateway",
  exposure: "all",
  usable: true,
  default: "gpt-6.1",
  choosable: true,
  models: [
    {
      id: "opus",
      label: "Claude Opus 5.5",
      vendor: "anthropic",
      provider: "gateway",
      account,
    },
    {
      id: "gpt-6.1",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      provider: "gateway",
      account,
    },
    {
      id: "gemini",
      label: "Gemini 4",
      vendor: "google",
      provider: "gateway",
      account,
    },
    {
      id: "gpt-5.4",
      label: "GPT-5.4",
      vendor: "openai",
      provider: "gateway",
      account,
    },
  ],
};

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

async function open(onChange = mock((_pick: ModelPick) => {})) {
  const view = render(
    <ConversationModelMenu
      catalogue={catalogue}
      onChange={onChange}
      value={{ model: "gpt-6.1", effort: null }}
    />,
  );
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: /AI model|Modelo de IA/ }));
  return { view, dialog: await view.findByRole("dialog"), onChange };
}

test("the list shows one group per provider, the one in use first, titles included", async () => {
  const { dialog } = await open();
  const groups = [...dialog.querySelectorAll('[data-testid="model-group"]')];
  expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
    "OpenAI",
    "Claude",
    "Google",
  ]);
  expect(
    [...dialog.querySelectorAll('[data-testid="model-group-title"]')].map(
      (title) => title.textContent,
    ),
  ).toEqual(["OpenAI", "Claude", "Google"]);
  expect(
    [...(groups[0] as HTMLElement).querySelectorAll('[role="option"]')].map(
      (option) => option.textContent,
    ),
  ).toEqual([
    expect.stringContaining("GPT-5.4"),
    expect.stringContaining("GPT-6.1 Terra"),
  ]);
});

test("choosing a model saves what it always saved", async () => {
  const { dialog, onChange } = await open();
  const options = [...dialog.querySelectorAll('[role="option"]')];
  const opus = options.find((option) => option.textContent?.includes("Opus"));
  await userEvent.setup({ document }).click(opus as Element);
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange.mock.calls[0]?.[0]).toMatchObject({
    model: "opus",
    accountId: "gw",
  });
});
