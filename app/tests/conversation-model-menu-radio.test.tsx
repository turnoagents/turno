import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ModelCatalogue } from "@/lib/models/queries";
import { settleReactWork } from "./settle-react-work";

// See `conversation-model-menu.test.tsx`: the marks are stubbed so the neutral fallback draws.
mock.module("@/lib/marks", () => ({ markFor: () => null }));
const { ConversationModelMenu } = await import(
  "@/components/channels/conversation-model-menu"
);

/*
 * #370: the choice is a radio mark at the left of the row (filled with a check on the one chosen),
 * in the model list and in the effort column, and the Claude plan's models are named as a plan.
 */
const plan = {
  id: "plan-1",
  label: "a@example.com",
  via: "subscription" as const,
};
const catalogue: ModelCatalogue = {
  provider: "anthropic",
  source: "anthropic",
  exposure: "all",
  usable: true,
  default: "claude-sonnet-5-5",
  choosable: true,
  models: [
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      vendor: "anthropic",
      provider: "claude-code",
      account: plan,
      efforts: ["low", "high", "max"],
      defaultEffort: "max",
      tier: "current",
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      vendor: "anthropic",
      provider: "claude-code",
      account: plan,
      efforts: ["low", "high", "max"],
      defaultEffort: "max",
      tier: "current",
    },
  ],
};

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

async function open() {
  const view = render(
    <ConversationModelMenu
      catalogue={catalogue}
      onChange={mock(() => {})}
      value={{ model: "claude-opus-5-5", effort: "max", accountId: "plan-1" }}
    />,
  );
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: /AI model|Modelo de IA/ }));
  return view.findByRole("dialog");
}

/** The radio mark is the first thing in a row: filled (`data-checked="true"`) on the one chosen. */
function markOf(row: Element) {
  return row.firstElementChild?.getAttribute("data-checked");
}

test("the model chosen is marked as a filled radio at the left; the others are empty radios", async () => {
  const dialog = await open();
  const rows = [...dialog.querySelectorAll('[role="option"]')];
  const opus = rows.find((row) => row.textContent?.includes("Opus 5.5"));
  const sonnet = rows.find((row) => row.textContent?.includes("Sonnet 5.5"));
  expect(opus?.getAttribute("aria-selected")).toBe("true");
  expect(markOf(opus as Element)).toBe("true");
  expect(sonnet?.getAttribute("aria-selected")).toBe("false");
  expect(markOf(sonnet as Element)).toBe("false");
});

test("the effort column is titled as effort, and its chosen level is the radio that is filled", async () => {
  const dialog = await open();
  const effort = dialog.querySelector('[data-slot="model-effort"]');
  expect(effort).not.toBeNull();
  const listbox = effort?.querySelector('[role="listbox"]');
  expect(listbox?.getAttribute("aria-label")).toMatch(/^(Effort|Esforço)$/);
  const levels = [...(listbox?.querySelectorAll('[role="option"]') ?? [])];
  const max = levels.find((row) => row.textContent?.includes("Max"));
  const low = levels.find((row) => row.textContent?.includes("Low"));
  expect(max?.getAttribute("aria-selected")).toBe("true");
  expect(markOf(max as Element)).toBe("true");
  expect(markOf(low as Element)).toBe("false");
});
