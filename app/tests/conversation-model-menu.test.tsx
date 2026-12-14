import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "@/i18n";
import type { ModelPick } from "@/lib/models/effort";
import type { ModelCatalogue } from "@/lib/models/queries";
import { settleReactWork } from "./settle-react-work";

// Another file's mark stub leaks process-wide (Bun keeps the last module mock), so this file takes
// the module back before loading the menu: an unknown provider must get the neutral fallback.
mock.module("@/lib/marks", () => ({ markFor: () => null }));
const { ConversationModelMenu } = await import(
  "@/components/channels/conversation-model-menu"
);

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5",
  choosable: true,
  usable: true,
  account: "team@example.com",
  models: [
    {
      id: "gpt-6",
      label: "GPT-6",
      vendor: "openai",
      isNew: true,
      efforts: ["low", "high"],
      defaultEffort: "high",
    },
    { id: "gpt-5", label: "GPT-5", vendor: "openai", efforts: ["low", "high"] },
    { id: "gpt-4.1", label: "GPT-4.1", vendor: "openai" },
    { id: "gpt-4o", label: "GPT-4o", vendor: "openai" },
    { id: "gpt-3.5", label: "GPT-3.5", vendor: "openai", tier: "older" },
  ],
};

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function draw(
  onChange = mock(() => {}),
  value: ModelPick = { model: "gpt-5", effort: null },
  onAddAccount?: () => void,
) {
  const view = render(
    <ConversationModelMenu
      catalogue={catalogue}
      onChange={onChange}
      value={value}
      {...(onAddAccount ? { onAddAccount } : {})}
    />,
  );
  return view;
}

async function open(view: ReturnType<typeof draw>) {
  // The label is translated, so the test finds it in either language.
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: /AI model|Modelo de IA/ }));
  return view.findByRole("dialog");
}

test("the picker is the design system's 480 with efforts, and as wide as its content without", async () => {
  const view = draw();
  const dialog = await open(view);
  // The model in use takes efforts: accounts 56 + models 320 + "Raciocínio" 168 = 34rem (544).
  expect(dialog.className).toContain("w-[min(34rem,calc(100vw-2rem))]");
  expect(dialog.className).not.toContain("31rem");
  // Radius 12, a hairline and the menu shadow; the ring the other popovers wear is off.
  expect(dialog.className).toContain("rounded-xl");
  expect(dialog.className).toContain("ring-0");
  expect(dialog.className).toContain("shadow-[0_4px_16px");
});

test("the effort column lists only the efforts the model takes, as options, with the running one checked", async () => {
  const onChange = mock(() => {});
  const view = draw(onChange, { model: "gpt-6", effort: "low" });
  const popup = await open(view);
  const column = within(popup).getByRole("listbox", { name: "Effort" });
  const rows = within(column).getAllByRole("option");
  expect(rows.map((row) => row.getAttribute("aria-selected"))).toContain(
    "true",
  );
  const checked = rows.filter(
    (row) => row.getAttribute("aria-selected") === "true",
  );
  expect(checked).toHaveLength(1);
  expect(checked[0]?.textContent).toContain("Low");
  // The choice is a filled radio at the left of its row; the others are empty (#370).
  expect(checked[0]?.firstElementChild?.getAttribute("data-checked")).toBe(
    "true",
  );
  expect(
    rows
      .filter((row) => row !== checked[0])
      .map((row) => row.firstElementChild?.getAttribute("data-checked")),
  ).toEqual(rows.slice(1).map(() => "false"));
  // "Default" sits beside the provider's own effort (and only there).
  expect(within(column).getAllByText("Default")).toHaveLength(1);
  await userEvent
    .setup({ document })
    .click(rows[rows.length - 1] as HTMLElement);
  expect(onChange).toHaveBeenCalledTimes(1);
});

test("a model with no effort has no column and a narrower popup", async () => {
  const view = draw(
    mock(() => {}),
    { model: "gpt-4.1", effort: null },
  );
  const popup = await open(view);
  expect(within(popup).queryByRole("listbox", { name: "Effort" })).toBeNull();
  expect(popup.className).toContain("w-[min(19.5rem,calc(100vw-2rem))]");
});

test("every model row carries its maker's mark at 16, and a row with none keeps the column empty", async () => {
  const view = draw();
  const popup = await open(view);
  const rows = within(popup)
    .getAllByRole("option")
    .filter((row) => !row.closest('[data-slot="model-effort"]'));
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    // The first child is the mark's tile (an image, or an empty reserved box), never an icon.
    const first = row.firstElementChild as HTMLElement;
    expect(first.className).toContain("size-4");
    expect(first.tagName === "IMG" || first.tagName === "SPAN").toBe(true);
    expect(row.querySelector("svg.tabler-icon-cube, svg.lucide")).toBeNull();
  }
});

test("the chip names the model, the effort and the account", () => {
  const view = draw(
    mock(() => {}),
    { model: "gpt-6", effort: "low" },
  );
  const chip = view.getByRole("button", { name: /AI model/ });
  expect(chip.textContent).toContain("GPT-6");
  expect(chip.textContent).toContain("Low");
  // On a phone the effort and the account keep their room (#606); the model name gives way.
  const effort = [...chip.querySelectorAll("span")].find((span) =>
    span.textContent?.includes("Low"),
  );
  expect(effort?.className).not.toContain("hidden");
});

test("with no model that can run, the chip asks for one instead of naming the configured default", async () => {
  const onAddAccount = mock(() => {});
  const unusable: ModelCatalogue = {
    ...catalogue,
    default: "gpt-6-astra",
    choosable: false,
    usable: false,
    models: [{ id: "gpt-6-astra", label: "GPT-6 Astra", vendor: "openai" }],
  };
  const view = render(
    <ConversationModelMenu
      catalogue={unusable}
      onChange={() => {}}
      onAddAccount={onAddAccount}
      value={{ model: "gpt-6-astra", effort: null }}
    />,
  );
  const chip = view.getByRole("button", {
    name: i18n.t("Choose a model"),
  });
  expect(chip.textContent).toBe(i18n.t("Choose a model"));
  expect(chip.textContent).not.toContain("GPT-6 Astra");
  // Nothing to pick from: the chip opens the "no model" card, whose one way out is connecting an AI.
  expect(view.queryByRole("dialog")).toBeNull();
  const user = userEvent.setup({ document });
  await user.click(chip);
  const card = await view.findByRole("dialog");
  expect(within(card).getByText("No model can run yet")).toBeTruthy();
  expect(
    within(card).getByText("Connect an AI account or key to pick a model."),
  ).toBeTruthy();
  expect(onAddAccount).toHaveBeenCalledTimes(0);
  await user.click(
    within(card).getByRole("button", { name: "Open Settings › AI" }),
  );
  expect(onAddAccount).toHaveBeenCalledTimes(1);
});

test("with no model that can run and no callback, the chip is a link to the AI settings", () => {
  const view = render(
    <ConversationModelMenu
      catalogue={{
        ...catalogue,
        default: "gpt-6-astra",
        choosable: false,
        usable: false,
        models: [{ id: "gpt-6-astra", label: "GPT-6 Astra", vendor: "openai" }],
      }}
      onChange={() => {}}
      value={{ model: "gpt-6-astra", effort: null }}
    />,
  );
  const link = view.getByRole("link", { name: i18n.t("Choose a model") });
  expect(link.getAttribute("href")).toBe("/settings/ai");
  expect(link.textContent).not.toContain("GPT-6 Astra");
});

test("the popup has a search and the models, with the current one checked", async () => {
  const view = draw();
  const popup = await open(view);

  expect(
    within(popup).getByRole("textbox", { name: "Search models" }),
  ).toBeTruthy();
  expect(
    within(popup)
      .getByRole("option", { name: /GPT-5/ })
      .getAttribute("aria-selected"),
  ).toBe("true");
  // No provider fills a speed today, so the row is not drawn rather than drawn empty.
  expect(within(popup).queryByText("Speed")).toBeNull();
});

test("every connected account gets a mark, numbered only when the provider repeats", async () => {
  const twoClaude: ModelCatalogue = {
    provider: "anthropic",
    source: "gateway",
    exposure: "all",
    default: "claude-opus-5-5",
    choosable: true,
    usable: true,
    models: [
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        vendor: "anthropic",
        provider: "anthropic",
        account: { id: "c1", label: "Pessoal", via: "subscription" },
      },
      {
        id: "claude-sonnet-5-5",
        label: "Claude Sonnet 5.5",
        vendor: "anthropic",
        provider: "anthropic",
        account: { id: "c2", label: "Trabalho", via: "subscription" },
      },
      {
        id: "gpt-6-astra",
        label: "GPT-6 Astra",
        vendor: "openai",
        provider: "openai",
        account: { id: "o1", label: "ChatGPT Plus", via: "subscription" },
      },
    ],
  };
  const view = render(
    <ConversationModelMenu
      catalogue={twoClaude}
      onChange={() => {}}
      value={{ model: "claude-opus-5-5", effort: null }}
    />,
  );
  const popup = await open(view as never);

  const tabs = within(popup).getAllByRole("tab");
  expect(tabs).toHaveLength(3);
  // Two Claude accounts are numbered; the lone ChatGPT is not. The mark may be a monogram where the
  // maker has none drawn (#372), so the number is read on its own, not the tab's whole text.
  expect(within(tabs[0] as HTMLElement).getByText("1")).toBeTruthy();
  expect(within(tabs[1] as HTMLElement).getByText("2")).toBeTruthy();
  expect(within(tabs[2] as HTMLElement).queryByText(/^\d$/)).toBeNull();
});

test("the header names the account chosen and who signed in", async () => {
  const onePlan: ModelCatalogue = {
    provider: "anthropic",
    source: "gateway",
    exposure: "all",
    default: "claude-opus-5-5",
    choosable: true,
    usable: true,
    models: [
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        vendor: "anthropic",
        provider: "anthropic",
        account: {
          id: "c1",
          label: "ana@example.com",
          via: "subscription",
        },
      },
    ],
  };
  const view = render(
    <ConversationModelMenu
      catalogue={onePlan}
      onChange={() => {}}
      value={{ model: "claude-opus-5-5", effort: null }}
    />,
  );
  const popup = await open(view as never);

  expect(within(popup).getByText("Claude")).toBeTruthy();
  // The full address sits under the name; how it is paid for is in the tooltip.
  expect(within(popup).getByText("ana@example.com")).toBeTruthy();
  expect(
    within(popup).getByText("ana@example.com").getAttribute("title"),
  ).toBe("ana@example.com · Your subscription");
});

test("a person with two plans sees each account's own models, and the other account's name", async () => {
  const twoPlans: ModelCatalogue = {
    provider: "openai",
    source: "gateway",
    exposure: "all",
    default: "gpt-6-astra",
    choosable: true,
    usable: true,
    models: [
      {
        id: "gpt-6-astra",
        label: "GPT-6 Astra",
        vendor: "openai",
        provider: "openai",
        account: { id: "o1", label: "ChatGPT Plus", via: "subscription" },
      },
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        vendor: "anthropic",
        provider: "anthropic",
        account: { id: "c1", label: "Claude Pessoal", via: "subscription" },
      },
    ],
  };
  const onChange = mock(() => {});
  const view = render(
    <ConversationModelMenu
      catalogue={twoPlans}
      onChange={onChange}
      value={{ model: "gpt-6-astra", effort: null }}
    />,
  );
  const popup = await open(view as never);

  // The installation's model is not on screen: this catalogue belongs to two accounts.
  const tabs = within(popup).getAllByRole("tab");
  await userEvent.setup({ document }).click(tabs[1] as HTMLElement);

  // The second account's list, and picking its model asks for it.
  const option = within(popup).getByRole("option", { name: /Claude Opus 5.5/ });
  await userEvent.setup({ document }).click(option);
  // With the account it was listed under: two accounts can serve one model, and the pick has to
  // say whose credential the conversation spends (`SCRUM` 15/11, #104).
  expect(onChange).toHaveBeenCalledWith({
    model: "claude-opus-5-5",
    effort: null,
    accountId: "c1",
  });
});

test("a saved pick opens on its own account, not the first one serving that model", async () => {
  /*
   * THE CASE THAT BROKE ON SCREEN (`SCRUM` 15/11, #104). Both Claude accounts list the same model
   * id; the conversation saved the second one. Looking the model up by id alone opened the picker
   * on the first account, so the button named a credential the person had not chosen.
   */
  const twoClaudes: ModelCatalogue = {
    provider: "anthropic",
    source: "anthropic",
    exposure: "all",
    default: "claude-opus-5-5",
    choosable: true,
    usable: true,
    models: [
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        vendor: "anthropic",
        provider: "anthropic",
        account: { id: "c1", label: "pessoal@example.com", via: "key" },
      },
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        vendor: "anthropic",
        provider: "anthropic",
        account: { id: "c2", label: "trabalho@example.com", via: "key" },
      },
    ],
  };
  const view = render(
    <ConversationModelMenu
      catalogue={twoClaudes}
      onChange={() => {}}
      value={{
        model: "claude-opus-5-5",
        effort: null,
        accountId: "c2",
      }}
    />,
  );

  expect(view.getByRole("button", { name: /AI model/ }).textContent).toContain(
    "trabalho@example.com",
  );
  const popup = await open(view as never);
  expect(
    within(popup)
      .getByRole("tab", { name: "trabalho@example.com" })
      .getAttribute("aria-selected"),
  ).toBe("true");
});

test("the '+' opens the place to add an account", async () => {
  const onAddAccount = mock(() => {});
  const view = draw(
    mock(() => {}),
    { model: "gpt-5", effort: null },
    () => {
      onAddAccount();
    },
  );
  const popup = await open(view);

  await userEvent
    .setup({ document })
    .click(within(popup).getByRole("button", { name: "Add an account" }));
  expect(onAddAccount).toHaveBeenCalled();
});

test("an older model is behind its own section, with the count", async () => {
  const view = draw();
  const popup = await open(view);

  const older = within(popup).getByRole("button", { name: /Older models/ });
  expect(older.textContent).toContain("1");
  // Collapsed until asked for.
  expect(within(popup).queryByRole("option", { name: /GPT-3.5/ })).toBeNull();
  await userEvent.setup({ document }).click(older);
  expect(within(popup).getByRole("option", { name: /GPT-3.5/ })).toBeTruthy();
});

test("in pt-BR the popup reads in Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  try {
    const view = draw();
    const popup = await open(view);
    expect(within(popup).getByPlaceholderText("Buscar modelos")).toBeTruthy();
    expect(
      within(popup).getByRole("button", { name: /Modelos anteriores/ }),
    ).toBeTruthy();
    expect(within(popup).getByText("Esforço")).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

/**
 * SPEED APPEARS ONLY WHERE THE MODEL HAS ONE (`SCRUM` 15/11, #104). Nothing invents a second row
 * for a model with a single speed; a model the provider sells at two speeds shows both.
 */
/*
 * THE SPEED ROW IS HIDDEN UNTIL IT DOES SOMETHING (CEO 15/11, #130). The catalogue carries the
 * faster tiers and the control was finished, but the choice was neither saved nor sent to the
 * provider, so it changed nothing. A control that changes nothing is worse than no control: it
 * invites a choice the product then ignores. It comes back with `speedSettled` in the component.
 */
test("Speed is not offered at all while the choice is not saved", async () => {
  const fast: ModelCatalogue = {
    provider: "openai",
    source: "openai",
    exposure: "all",
    default: "gpt-6-fast",
    choosable: true,
    usable: true,
    models: [
      {
        id: "gpt-6-fast",
        label: "GPT-6 Fast",
        vendor: "openai",
        efforts: ["low", "high"],
        speeds: ["standard", "fast"],
        defaultSpeed: "standard",
      },
    ],
  };
  const view = render(
    <ConversationModelMenu
      catalogue={fast}
      onChange={() => {}}
      value={{ model: "gpt-6-fast", effort: null }}
    />,
  );
  const popup = await open(view as never);
  expect(within(popup).queryByText("Speed")).toBeNull();
  cleanup();

  const single = render(
    <ConversationModelMenu
      catalogue={{
        ...fast,
        models: [{ id: "gpt-6-fast", label: "GPT-6 Fast", vendor: "openai" }],
      }}
      onChange={() => {}}
      value={{ model: "gpt-6-fast", effort: null }}
    />,
  );
  const plain = await open(single as never);
  expect(within(plain).queryByText("Speed")).toBeNull();
});

/**
 * THE BUTTON NAMES THE MODEL WITHOUT THE PRODUCT ITS MARK ALREADY SAYS, AND "NEW" NEEDS A CONTRAST
 * (`SCRUM` 15/11, #104). "Opus 5.5" on the button, "Claude Opus 5.5" in the list; and a list whose
 * visible rows are all new carries no tag, because three tags in a row tell a person nothing.
 */
describe("the button's name and the new tag", () => {
  const claude = (isNew: boolean[]): ModelCatalogue => ({
    provider: "anthropic",
    source: "gateway",
    exposure: "all",
    default: "claude-opus-5-5",
    choosable: true,
    usable: true,
    models: isNew.map((flag, index) => ({
      id: `claude-model-${index}`,
      label: `Claude Model ${index}`,
      vendor: "anthropic",
      ...(flag ? { isNew: true } : {}),
    })),
  });
  const drawn = (list: ModelCatalogue) =>
    render(
      <ConversationModelMenu
        catalogue={list}
        onChange={() => {}}
        value={{ model: "claude-model-0", effort: null }}
      />,
    );

  test("the button and the list both keep the whole name, vendor word included (#393)", async () => {
    const view = drawn(claude([false, false]));
    const button = view.getByRole("button", { name: /AI model/ });
    expect(button.textContent).toContain("Claude Model 0");
    const popup = await open(view as never);
    expect(
      within(popup).getByRole("option", { name: /Claude Model 0/ }),
    ).toBeTruthy();
  });

  test("every row new: no tag at all", async () => {
    const view = drawn(claude([true, true, true]));
    const popup = await open(view as never);
    expect(within(popup).queryByText("New")).toBeNull();
  });

  test("a new row beside one that is not keeps its tag", async () => {
    const view = drawn(claude([true, false, false]));
    const popup = await open(view as never);
    expect(within(popup).getAllByText("New")).toHaveLength(1);
  });
});

test("an account whose name is all the header has says it once, not twice (#393)", async () => {
  const view = render(
    <ConversationModelMenu
      catalogue={{
        provider: "openai",
        source: "gateway",
        exposure: "all",
        default: "a",
        choosable: true,
        usable: true,
        models: [
          {
            id: "a",
            label: "DeepSeek V4.1 Flash",
            provider: "commandcode",
            account: { id: "cc", label: "Meu CommandCode", via: "key" },
          },
        ],
      }}
      onChange={() => {}}
      value={{ model: "a", effort: null }}
    />,
  );
  const popup = await open(view as never);
  expect(within(popup).getAllByText("Meu CommandCode")).toHaveLength(1);
});

test("a group is headed by the provider's own title or the maker's name, never an id (#393)", async () => {
  const view = render(
    <ConversationModelMenu
      catalogue={{
        provider: "openai",
        source: "gateway",
        exposure: "all",
        default: "a",
        choosable: true,
        usable: true,
        models: [
          {
            id: "a",
            label: "Kimi K3",
            vendor: "moonshotai",
            group: "Open Source",
            provider: "commandcode",
            account: { id: "cc", label: "CC", via: "key" },
          },
          {
            id: "b",
            label: "Claude Opus 5.5",
            vendor: "anthropic",
            group: "Anthropic",
            provider: "commandcode",
            account: { id: "cc", label: "CC", via: "key" },
          },
          {
            id: "c",
            label: "Mystery",
            vendor: "zai-org",
            provider: "commandcode",
            account: { id: "cc", label: "CC", via: "key" },
          },
        ],
      }}
      onChange={() => {}}
      value={{ model: "a", effort: null }}
    />,
  );
  const popup = await open(view as never);
  const titles = within(popup)
    .getAllByTestId("model-group-title")
    .map((node) => node.textContent);
  expect(titles).toEqual(["Open Source", "Anthropic", "Other models"]);
  expect(popup.textContent).not.toContain("moonshotai");
  expect(popup.textContent).not.toContain("zai-org");
});

test("picking a model with efforts keeps the menu open, so its effort column shows (CEO, 13/12)", async () => {
  function Live() {
    const [value, setValue] = (
      require("react") as typeof import("react")
    ).useState<ModelPick>({ model: "gpt-4.1", effort: null });
    return (
      <ConversationModelMenu
        catalogue={catalogue}
        onChange={(next) => setValue(next)}
        value={value}
      />
    );
  }
  const view = render(<Live />);
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: /AI model|Modelo de IA/ }));
  const popup = await view.findByRole("dialog");
  expect(within(popup).queryByRole("listbox", { name: "Effort" })).toBeNull();
  await user.click(within(popup).getByRole("option", { name: /GPT-6/ }));
  const after = await view.findByRole("dialog");
  expect(
    await within(after).findByRole("listbox", { name: "Effort" }),
  ).toBeTruthy();
});

test("picking a model with no effort closes the menu as before", async () => {
  const onChange = mock(() => {});
  const view = draw(onChange, { model: "gpt-5", effort: null });
  const popup = await open(view);
  await userEvent
    .setup({ document })
    .click(within(popup).getByRole("option", { name: /GPT-4\.1/ }));
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(view.queryByRole("dialog")).toBeNull();
});
