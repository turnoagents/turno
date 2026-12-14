import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConversationModelMenu } from "@/components/channels/conversation-model-menu";
import { modelAccounts } from "@/lib/models/accounts";
import type { ModelCatalogue } from "@/lib/models/queries";
import { settleReactWork } from "./settle-react-work";

/*
 * #544. THE ACCOUNT COLUMN IS THE SERVER'S LIST, NOT THE MODELS IT MANAGED TO READ.
 *
 * The picker's column used to be built from the models it received, so an account whose `/models`
 * came back empty — a plan mid-refresh, a provider that refused the listing for a moment — silently
 * disappeared, and there was no way to choose that plan at all. The catalogue now names the
 * accounts; this file holds the screen to it.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "gateway",
  exposure: "all",
  default: "deepseek/deepseek-v4.1-flash",
  choosable: true,
  usable: true,
  accountBacked: true,
  accounts: [
    {
      id: "acc-cc",
      label: "CommandCode",
      via: "key",
      provider: "commandcode",
      modelsListed: true,
    },
    {
      id: "acc-gpt",
      label: "ChatGPT",
      via: "subscription",
      provider: "openai",
      modelsListed: false,
    },
  ],
  models: [
    {
      id: "deepseek/deepseek-v4.1-flash",
      label: "DeepSeek V4.1 Flash",
      vendor: "deepseek",
      provider: "commandcode",
      account: { id: "acc-cc", label: "CommandCode", via: "key" },
    },
  ],
};

function draw(onChange = () => {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ConversationModelMenu
        catalogue={catalogue}
        onChange={onChange}
        value={{ model: "deepseek/deepseek-v4.1-flash", effort: null }}
      />
    </QueryClientProvider>,
  );
  return view;
}

async function open(view: ReturnType<typeof draw>) {
  const trigger = view.getByRole("button", { name: /AI model/ });
  await userEvent.setup({ document }).click(trigger);
  return view.getByRole("dialog");
}

describe("#544 the account column", () => {
  test("the accounts the server names are the column, including one with no models read", () => {
    expect(modelAccounts(catalogue).map((group) => group.id)).toEqual([
      "acc-cc",
      "acc-gpt",
    ]);
    expect(
      modelAccounts(catalogue).find((group) => group.id === "acc-gpt")
        ?.modelsListed,
    ).toBe(false);
  });

  test("the picker draws both accounts, with the changed label and its mark", async () => {
    const view = draw();
    const popup = await open(view);
    const tabs = within(popup).getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "CommandCode",
      "ChatGPT",
    ]);
    cleanup();
  });

  test("browsing another account never renames the saved pair on the chip", async () => {
    /*
     * THE CHIP IS THE SAVED PAIR (#544). Opening the popover and clicking the ChatGPT tab asks to
     * see that plan's models; it does not move the conversation there. The chip used to take the
     * browsed account (`activeAccount`), so it read "DeepSeek V4.1 Flash · ChatGPT" — a model that
     * account does not serve. The popover's heading still follows the column, which is the one
     * thing on screen that is about browsing.
     */
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <ConversationModelMenu
          catalogue={catalogue}
          onChange={() => {}}
          value={{
            model: "deepseek/deepseek-v4.1-flash",
            effort: null,
            accountId: "acc-cc",
          }}
        />
      </QueryClientProvider>,
    );
    const chip = view.getByRole("button", { name: /AI model/ });
    expect(chip.textContent).toContain("CommandCode");
    const popup = await open(view as never);
    const tabs = within(popup).getAllByRole("tab");
    await userEvent.setup({ document }).click(tabs[1] as HTMLElement);
    expect(within(popup).getByText("ChatGPT")).toBeTruthy();
    expect(chip.textContent).toContain("CommandCode");
    expect(chip.textContent).not.toContain("ChatGPT");
    cleanup();
  });

  test("an account whose listing failed says so instead of an empty list", async () => {
    const view = draw();
    const popup = await open(view);
    const tabs = within(popup).getAllByRole("tab");
    await userEvent.setup({ document }).click(tabs[1] as HTMLElement);
    expect(
      within(popup).getByText(
        "This account's models couldn't be read. Try again in a moment.",
      ),
    ).toBeTruthy();
    cleanup();
  });

  test("an account whose plan is gone asks to connect it again", async () => {
    const gone: ModelCatalogue = {
      ...catalogue,
      accounts: [
        {
          id: "acc-cc",
          label: "CommandCode",
          via: "key",
          provider: "commandcode",
          modelsListed: true,
        },
        {
          id: "acc-gpt",
          label: "ChatGPT",
          via: "subscription",
          provider: "openai",
          modelsListed: false,
          needsReconnect: true,
        },
      ],
    };
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <ConversationModelMenu
          catalogue={gone}
          onChange={() => {}}
          value={{ model: "deepseek/deepseek-v4.1-flash", effort: null }}
        />
      </QueryClientProvider>,
    );
    const popup = await open(view as never);
    const tabs = within(popup).getAllByRole("tab");
    await userEvent.setup({ document }).click(tabs[1] as HTMLElement);
    expect(
      within(popup).getByText("This account needs to be connected again."),
    ).toBeTruthy();
    cleanup();
  });
});
