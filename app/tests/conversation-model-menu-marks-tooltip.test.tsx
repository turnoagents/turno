import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ModelCatalogue } from "@/lib/models/queries";
import { settleReactWork } from "./settle-react-work";

// No maker's mark is vendored here: the account column falls back to its letter (#372).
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
      id: "gpt-6.1",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      provider: "gateway",
      account,
    },
    {
      id: "mistral-large",
      label:
        "Mistral Large 3 (long name that the list cuts short in a narrow popup)",
      vendor: "mistral",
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

async function open() {
  const view = render(
    <ConversationModelMenu
      catalogue={catalogue}
      onChange={mock(() => {})}
      value={{ model: "gpt-6.1", effort: null }}
    />,
  );
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: /AI model|Modelo de IA/ }));
  return { view, dialog: await view.findByRole("dialog") };
}

test("no model row and not the button carries a mark or a letter (#393)", async () => {
  const { view, dialog } = await open();
  const rows = [...dialog.querySelectorAll('[role="option"]')];
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.querySelector("img")).toBeNull();
    expect(row.querySelector('[data-testid="vendor-monogram"]')).toBeNull();
    // The radio mark is the only decoration left before the name.
    expect(row.querySelectorAll("[aria-hidden]").length).toBeLessThanOrEqual(1);
  }
  const trigger = view.getByRole("button", { name: /AI model|Modelo de IA/ });
  expect(trigger.querySelector('[data-testid="vendor-monogram"]')).toBeNull();
  // The button reads the whole name now that no mark says who makes it.
  expect(trigger.textContent).toContain("GPT-6.1 Terra");
});

test("a row shows no tip with its name, on hover or on focus (#401)", async () => {
  const { dialog } = await open();
  const user = userEvent.setup({ document });
  const row = within(dialog).getByRole("option", { name: /Mistral Large 3/ });
  await user.hover(row);
  row.focus();
  // Long enough for any tip's delay to have passed.
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull();
  expect(row.getAttribute("title")).toBeNull();
});
