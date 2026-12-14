import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import i18n from "@/i18n";
import type { ConversationModel, ModelCatalogue } from "@/lib/models/queries";
import { useConversationModel, useDraftModel } from "@/lib/models/run-model";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));
// After the stub: a static import is hoisted and would load the real marks module first.
const { ModelPicker } = await import(
  "@/components/channels/composer/model-picker"
);

/*
 * The composer's model and thinking effort picker, and the pick a conversation keeps on the server.
 *
 * THE HARNESS IS THIS REPOSITORY'S: `GlobalRegistrator` in `beforeAll`/`afterAll` and `cleanup` in
 * `afterEach`, as `composer-collapse.test.tsx` explains. `fetch` is a fake of
 * `GET`/`PUT /api/channels/:id/model` holding one `{ model, effort }` per conversation, and it
 * refuses what the server refuses: a model the catalogue does not offer, and an effort the model
 * does not accept. So a pick the picker should never send fails here as it would there.
 */

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5.5",
  choosable: true,
  usable: true,
  models: [
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["none", "low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
    // Its provider does not say which effort it uses by default.
    {
      id: "gpt-6-sol",
      label: "GPT-6 Sol",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
    },
    {
      id: "gpt-5.5",
      label: "GPT-5.5",
      vendor: "openai",
      efforts: ["minimal", "low", "medium", "high"],
      defaultEffort: "medium",
    },
    // Takes no effort at all.
    { id: "gpt-4o", label: "GPT-4o", vendor: "openai" },
  ],
};

const originalFetch = globalThis.fetch;
let pendingWrite: Promise<void> | undefined;
let saved: Record<string, ConversationModel> = {};
let writes: ({ channelId: string } & ConversationModel)[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost/");
      const match = /^\/api\/channels\/([^/]+)\/model$/.exec(url.pathname);
      if (!match?.[1])
        return Response.json({ error: "not served" }, { status: 404 });
      const channelId = decodeURIComponent(match[1]);
      if (init?.method === "PUT") {
        const { model, effort } = JSON.parse(
          String(init.body),
        ) as ConversationModel;
        writes.push({ channelId, model, effort });
        const runs = catalogue.models.find(
          (option) => option.id === (model ?? catalogue.default),
        );
        if (!runs)
          return Response.json(
            { error: "That model isn't available. Pick another one." },
            { status: 400 },
          );
        if (effort !== null && !runs.efforts?.includes(effort))
          return Response.json(
            { error: `${runs.label} doesn't take that thinking effort.` },
            { status: 400 },
          );
        await pendingWrite;
        saved[channelId] = { model, effort };
      }
      return Response.json(saved[channelId] ?? { model: null, effort: null });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  saved = {};
  writes = [];
  pendingWrite = undefined;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

/** A conversation's composer control, wired as `channel-chat.tsx` wires it. */
function Conversation({ channelId = "conversation-a" }) {
  const run = useConversationModel(channelId, catalogue);
  return (
    <ModelPicker
      catalogue={catalogue}
      onChange={run.choose}
      saving={run.saving}
      value={run.value}
    />
  );
}

/** Draw a conversation's picker once its saved pick has loaded, and open it. */
async function openPicker(name: RegExp) {
  const view = render(<Conversation />, { wrapper });
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("combobox", { name }));
  const popup = await view.findByRole("dialog");
  return { view, user, popup };
}

/** The labelled group of efforts in the open popup, or null when the model takes none. */
function thinking(popup: HTMLElement) {
  return within(popup).queryByRole("group", { name: "Thinking" });
}

test("the trigger is a control icon and no name, with no maker's logo, and is named for screen readers (#393)", () => {
  const { getByRole } = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      value={{ model: "gpt-4o", effort: null }}
    />,
  );
  const trigger = getByRole("combobox", { name: "Model: GPT-4o" });
  expect(trigger.textContent).toBe("");
  expect(trigger.querySelector("img[data-mark]")).toBeNull();
});

/** The open popup of a picker drawn on its own. */
async function openStandalone(view: ReturnType<typeof render>, name: string) {
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("combobox", { name }));
  return await view.findByRole("dialog");
}

test("no row of the list carries a logo, a letter or an empty column (#393)", async () => {
  const view = render(
    <ModelPicker
      catalogue={{
        ...catalogue,
        models: [
          ...catalogue.models,
          { id: "fast", label: "fast" },
          {
            id: "gemini-3.8-flash",
            label: "Gemini 3.8 Flash",
            vendor: "google",
          },
          { id: "grok-4.7", label: "Grok 4.7", vendor: "xai" },
        ],
      }}
      onChange={() => {}}
      value={{ model: "grok-4.7", effort: null }}
    />,
  );
  const popup = await openStandalone(view, "Model: Grok 4.7");
  for (const row of within(popup).getAllByRole("option")) {
    expect(row.querySelector("img")).toBeNull();
    // The name is the first thing in the row.
    expect(row.firstElementChild?.textContent).toBe(
      row.textContent?.replace(/Default$/, ""),
    );
  }
});

test("two accounts serving one model id are two rows, and the pick names the account", async () => {
  /*
   * #544: five accounts can list the same `claude-haiku-5-5`. The row key used to be the model id
   * alone, so React reused one row for all five and the pick could land on the wrong account. The
   * account tabs are the visible grouping; the value carries the account.
   */
  const accounts = ["a1", "a2", "a3", "a4", "a5"].map((id, index) => ({
    id,
    label: `Conta ${index + 1}`,
    via: "subscription" as const,
    provider: "anthropic",
    modelsListed: true,
  }));
  const models = accounts.map((account) => ({
    id: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    vendor: "anthropic",
    provider: "anthropic",
    account: {
      id: account.id,
      label: account.label,
      via: "subscription" as const,
    },
  }));
  const onChange = mock((_pick: unknown) => {});
  const view = render(
    <ModelPicker
      catalogue={{
        ...catalogue,
        accounts,
        models,
        default: "claude-haiku-5-5",
      }}
      onChange={onChange}
      value={{ model: "claude-haiku-5-5", effort: null, accountId: "a1" }}
    />,
  );
  const popup = await openStandalone(view, "Model: Claude Haiku 5.5");
  const user = userEvent.setup({ document });
  const tabs = within(popup).getAllByRole("tab");
  expect(tabs.map((tab) => tab.textContent)).toEqual([
    "Conta 1",
    "Conta 2",
    "Conta 3",
    "Conta 4",
    "Conta 5",
  ]);
  await user.click(tabs[3] as HTMLElement);
  const row = within(popup).getByRole("option", {
    name: "Claude Haiku 5.5",
  });
  await user.click(row);
  expect(onChange).toHaveBeenCalledWith({
    model: "claude-haiku-5-5",
    effort: null,
    accountId: "a4",
  });
});

test("a model the plan refused is shown disabled, never offered", async () => {
  const refused = {
    ...catalogue.models[0]!,
    id: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    notInPlan: true,
  };
  const view = render(
    <ModelPicker
      catalogue={{ ...catalogue, models: [refused, catalogue.models[3]!] }}
      onChange={() => {}}
      value={{ model: "gpt-4o", effort: null }}
    />,
  );
  const popup = await openStandalone(view, "Model: GPT-4o");
  const row = within(popup).getByRole("option", {
    name: /Claude Haiku 5.5/,
  });
  expect(row.getAttribute("aria-disabled")).toBe("true");
  expect(row.textContent).toContain("Not in your plan");
});

test("the trigger names the chosen effort beside the model", () => {
  const { getByRole } = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      value={{ model: "gpt-6.1-terra", effort: "xhigh" }}
    />,
  );
  expect(
    getByRole("combobox", {
      name: "Model: GPT-6.1 Terra, thinking: Extra high",
    }),
  ).toBeTruthy();
});

test("with no effort chosen, the trigger names the model's own default", () => {
  const { getByRole } = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      value={{ model: "gpt-6.1-terra", effort: null }}
    />,
  );
  expect(
    getByRole("combobox", { name: "Model: GPT-6.1 Terra, thinking: Medium" }),
  ).toBeTruthy();
});

test("with no effort chosen and no default known, the trigger names the model alone", () => {
  const { getByRole } = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      value={{ model: "gpt-6-sol", effort: null }}
    />,
  );
  expect(getByRole("combobox", { name: "Model: GPT-6 Sol" })).toBeTruthy();
});

test("no usable model shows the way to connect one, never the configured default's name", async () => {
  const onConnect = mock(() => {});
  const view = render(
    <ModelPicker
      catalogue={{
        ...catalogue,
        default: "gpt-6-astra",
        choosable: false,
        usable: false,
        models: [{ id: "gpt-6-astra", label: "GPT-6 Astra", vendor: "openai" }],
      }}
      onChange={() => {}}
      onConnect={onConnect}
      value={{ model: "gpt-6-astra", effort: null }}
    />,
  );
  const trigger = view.getByRole("button", {
    name: i18n.t("Choose a model"),
  });
  expect(trigger.textContent).toBe(i18n.t("Choose a model"));
  expect(trigger.textContent).not.toContain("GPT-6 Astra");
  // It is not a combobox: there is no list to open, only the way to connect an AI.
  expect(view.queryByRole("combobox")).toBeNull();
  // The button opens the "no model" card; its own button is the way to Settings › AI.
  const user = userEvent.setup({ document });
  await user.click(trigger);
  const card = await view.findByRole("dialog");
  expect(within(card).getByText("No model can run yet")).toBeTruthy();
  expect(onConnect).toHaveBeenCalledTimes(0);
  await user.click(
    within(card).getByRole("button", { name: "Open Settings › AI" }),
  );
  expect(onConnect).toHaveBeenCalledTimes(1);
});

test("one allowed model shows the picker disabled with its name", () => {
  const view = render(
    <ModelPicker
      catalogue={{
        ...catalogue,
        choosable: false,
        usable: true,
        models: [catalogue.models[2]!],
      }}
      onChange={() => {}}
      value={{ model: "gpt-5.5", effort: null }}
    />,
  );
  const trigger = view.container.querySelector("button") as HTMLButtonElement;
  expect((trigger as HTMLButtonElement).disabled).toBe(true);
  expect(trigger.textContent).toContain("GPT-5.5");
});

test("a catalogue with no models at all offers the way to connect one", () => {
  const { getByRole } = render(
    <ModelPicker
      catalogue={{ ...catalogue, choosable: false, usable: false, models: [] }}
      onChange={() => {}}
      value={{ model: "gpt-5.5", effort: null }}
    />,
  );
  const link = getByRole("link", { name: i18n.t("Choose a model") });
  expect(link.getAttribute("href")).toBe("/settings/ai");
});

test("there is no picker before the models have loaded", () => {
  const { container } = render(
    <ModelPicker catalogue={undefined} onChange={() => {}} value={undefined} />,
  );
  expect(container.innerHTML).toBe("");
});

test("the Default tag is the same quiet text on a model row and an effort row", async () => {
  // The model row's tag used to share the highlight's fill and vanish on the row in use.
  saved["conversation-a"] = { model: "gpt-5.5", effort: null };
  const { popup } = await openPicker(/GPT-5\.5/);
  const tags = within(popup)
    .getAllByText("Default")
    .filter((tag) => tag.closest("[role=option]")?.textContent !== "Default");
  // The default model's row, and its default effort's row.
  expect(tags).toHaveLength(2);
  const [model, effort] = tags.map((tag) => tag.className);
  expect(model).toBe(effort);
  // Muted text, which reads on the highlighted row too.
  expect(model).toContain("text-muted-foreground");
});

test("choosing an effort saves the model with it, and the trigger names it", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { view, user, popup } = await openPicker(/GPT-6\.1 Terra/);

  const efforts = thinking(popup);
  expect(efforts).toBeTruthy();
  expect(
    within(efforts as HTMLElement)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["None", "Low", "MediumDefault", "High", "Extra high"]);
  // Nothing chosen yet, so the model's own default is the one in use.
  expect(
    within(efforts as HTMLElement)
      .getByRole("option", { name: /^Medium/ })
      .getAttribute("aria-selected"),
  ).toBe("true");

  await user.click(within(popup).getByRole("option", { name: "High" }));
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6.1-terra", effort: "high" },
    ]),
  );
  expect(
    await view.findByRole("combobox", {
      name: "Model: GPT-6.1 Terra, thinking: High",
    }),
  ).toBeTruthy();
  expect(saved["conversation-a"]).toEqual({
    model: "gpt-6.1-terra",
    effort: "high",
  });
});

test("choosing the effort marked Default saves none, so the model's own default follows", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: "high" };
  const { user, popup } = await openPicker(/thinking: High/);
  await user.click(within(popup).getByRole("option", { name: /^Medium/ }));
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6.1-terra", effort: null },
    ]),
  );
});

test("a model whose default effort is unknown offers Default first, and it saves none", async () => {
  saved["conversation-a"] = { model: "gpt-6-sol", effort: "high" };
  const { view, user, popup } = await openPicker(/GPT-6 Sol, thinking: High/);
  expect(
    within(thinking(popup) as HTMLElement)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Default", "Low", "Medium", "High"]);

  await user.click(within(popup).getByRole("option", { name: "Default" }));
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6-sol", effort: null },
    ]),
  );
  expect(
    await view.findByRole("combobox", { name: "Model: GPT-6 Sol" }),
  ).toBeTruthy();
});

test("switching to a model that does not take the effort resets it to the model's own", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: "xhigh" };
  const { view, user, popup } = await openPicker(/Extra high/);
  await user.click(within(popup).getByRole("option", { name: "GPT-6 Sol" }));
  // Sol takes no "xhigh", so none is sent: the server would refuse it.
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6-sol", effort: null },
    ]),
  );
  expect(
    await view.findByRole("combobox", { name: "Model: GPT-6 Sol" }),
  ).toBeTruthy();
  expect(saved["conversation-a"]).toEqual({ model: "gpt-6-sol", effort: null });
});

test("switching to a model that takes the effort keeps it", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: "high" };
  const { view, user, popup } = await openPicker(/thinking: High/);
  await user.click(within(popup).getByRole("option", { name: /^GPT-5\.5/ }));
  // GPT-5.5 is OpenBot's own model, so it is saved as null; the effort goes with it.
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: null, effort: "high" },
    ]),
  );
  expect(
    await view.findByRole("combobox", {
      name: "Model: GPT-5.5, thinking: High",
    }),
  ).toBeTruthy();
});

test("a model that takes no effort shows no thinking control", async () => {
  saved["conversation-a"] = { model: "gpt-4o", effort: null };
  const { popup } = await openPicker(/^Model: GPT-4o$/);
  expect(thinking(popup)).toBeNull();
  expect(
    within(popup)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["GPT-6.1 Terra", "GPT-6 Sol", "GPT-5.5Default", "GPT-4o"]);
});

test("a search looks only for models, and the efforts stay in their column", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { user, popup } = await openPicker(/GPT-6\.1 Terra/);
  await user.type(within(popup).getByPlaceholderText("Search models"), "sol");
  const models = () =>
    within(within(popup).getByRole("group", { name: "Models" }))
      .getAllByRole("option")
      .map((option) => option.textContent);
  await waitFor(() => expect(models()).toEqual(["GPT-6 Sol"]));
  expect(thinking(popup)).not.toBeNull();
});

test("a search no model matches says so", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { user, popup } = await openPicker(/GPT-6\.1 Terra/);
  await user.type(
    within(popup).getByPlaceholderText("Search models"),
    "nothing like it",
  );
  expect(await within(popup).findByText("No models match.")).toBeTruthy();
});

test("a conversation shows the pick the server holds for it", async () => {
  saved["conversation-a"] = { model: "gpt-4o", effort: null };
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.value).toEqual({ model: "gpt-4o", effort: null }),
  );
});

test("a conversation with no pick shows the default", async () => {
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.value).toEqual({ model: "gpt-5.5", effort: null }),
  );
});

test("picking saves to the server, and picking the default saves null", async () => {
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() => expect(result.current.value?.model).toBe("gpt-5.5"));

  act(() => result.current.choose({ model: "gpt-4o", effort: null }));
  await waitFor(() => expect(result.current.saving).toBe(false));
  await waitFor(() => expect(result.current.value?.model).toBe("gpt-4o"));

  act(() => result.current.choose({ model: "gpt-5.5", effort: null }));
  await waitFor(() => expect(result.current.value?.model).toBe("gpt-5.5"));
  expect(writes).toEqual([
    { channelId: "conversation-a", model: "gpt-4o", effort: null },
    { channelId: "conversation-a", model: null, effort: null },
  ]);
});

test("a saved pick no longer offered shows as the default", async () => {
  saved["conversation-a"] = { model: "gpt-3.5-turbo", effort: "high" };
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.value).toEqual({ model: "gpt-5.5", effort: "high" }),
  );
});

test("a saved effort the model does not take is not shown", async () => {
  saved["conversation-a"] = { model: "gpt-4o", effort: "high" };
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.value).toEqual({ model: "gpt-4o", effort: null }),
  );
});

test("while there is nothing to pick the server is not asked", async () => {
  const { result } = renderHook(
    () =>
      useConversationModel("conversation-a", {
        ...catalogue,
        choosable: false,
        usable: true,
      }),
    { wrapper },
  );
  expect(result.current.value).toEqual({ model: "gpt-5.5", effort: null });
  await settleReactWork();
  expect(writes).toEqual([]);
});

test("a new conversation's pick is held until it is created, and the defaults ask for nothing", () => {
  const { result } = renderHook(() => useDraftModel(catalogue));
  expect(result.current.value).toEqual({ model: "gpt-5.5", effort: null });
  expect(result.current.requested).toBeNull();

  act(() => result.current.choose({ model: "gpt-6.1-terra", effort: "high" }));
  expect(result.current.value).toEqual({
    model: "gpt-6.1-terra",
    effort: "high",
  });
  expect(result.current.requested).toEqual({
    model: "gpt-6.1-terra",
    effort: "high",
  });

  // The default model with an effort of its own still has something to save.
  act(() => result.current.choose({ model: "gpt-5.5", effort: "low" }));
  expect(result.current.requested).toEqual({ model: null, effort: "low" });

  // An effort the model does not take is dropped, never sent.
  act(() => result.current.choose({ model: "gpt-4o", effort: "low" }));
  expect(result.current.requested).toEqual({ model: "gpt-4o", effort: null });

  act(() => result.current.choose({ model: "gpt-5.5", effort: null }));
  expect(result.current.requested).toBeNull();
});

test("sending waits for the model save and refuses a failed save", async () => {
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() => expect(result.current.value?.model).toBe("gpt-5.5"));

  const write = Promise.withResolvers<void>();
  pendingWrite = write.promise;
  act(() => result.current.choose({ model: "gpt-4o", effort: null }));
  let sent = false;
  const send = result.current.beforeSend().then(() => {
    sent = true;
  });
  await settleReactWork();
  expect(sent).toBe(false);
  await act(async () => {
    write.resolve();
    await send;
  });
  expect(saved["conversation-a"]).toEqual({ model: "gpt-4o", effort: null });
  expect(sent).toBe(true);

  const failed = Promise.withResolvers<void>();
  pendingWrite = failed.promise;
  act(() => result.current.choose({ model: "gpt-6-sol", effort: "high" }));
  const refused = result.current.beforeSend();
  await act(async () => {
    failed.reject(new Error("save failed"));
    await expect(refused).rejects.toThrow("save failed");
  });
  expect(saved["conversation-a"]).toEqual({ model: "gpt-4o", effort: null });
});

/**
 * The picker inside a composer, as `composer.tsx` lays it out: the message box above, the picker
 * in the controls under it.
 */
function InComposer() {
  return (
    <div data-slot="composer">
      <div data-slot="composer-input">
        {/* biome-ignore lint/a11y/useSemanticElements: the composer's message box is this. */}
        <div
          aria-label="Message"
          aria-multiline="true"
          contentEditable
          role="textbox"
          suppressContentEditableWarning
          tabIndex={0}
        />
      </div>
      <Conversation />
    </div>
  );
}

/*
 * Found on Windows by two testers: picking a model that thinks left the popup open on both
 * columns, for its efforts, and the next click, meant for the message box, landed on another
 * model in the list. Both ended up on a model they never chose. A model that takes no effort
 * closes the popup into the message box; one that does keeps it open on its efforts alone, with
 * no model left to click, and picking an effort closes it into the message box.
 */
test("picking a model that takes no effort closes the popup and puts the person back in the message box", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const view = render(<InComposer />, { wrapper });
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("combobox", { name: /GPT-6\.1 Terra/ }),
  );
  const popup = await view.findByRole("dialog");
  await user.click(within(popup).getByRole("option", { name: "GPT-4o" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  const message = view.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(document.activeElement).toBe(message));
  // The next click goes to the message box: nothing else is picked.
  await user.click(message);
  await act(async () => {});
  expect(writes).toEqual([
    { channelId: "conversation-a", model: "gpt-4o", effort: null },
  ]);
});

test("picking a model that thinks keeps the popup on its efforts alone, so no other model can be picked", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const view = render(<InComposer />, { wrapper });
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("combobox", { name: /GPT-6\.1 Terra/ }),
  );
  const popup = await view.findByRole("dialog");
  await user.click(within(popup).getByRole("option", { name: "GPT-6 Sol" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  // Still open, on GPT-6 Sol's efforts and nothing else: no model is there to be clicked.
  const open = view.getByRole("dialog");
  expect(
    within(open)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Default", "Low", "Medium", "High"]);
  expect(within(open).queryByRole("group", { name: "Models" })).toBeNull();

  // Picking an effort closes it, into the message box.
  await user.click(within(open).getByRole("option", { name: "High" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  const message = view.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(document.activeElement).toBe(message));
  await user.click(message);
  await act(async () => {});
  expect(writes).toEqual([
    { channelId: "conversation-a", model: "gpt-6-sol", effort: null },
    { channelId: "conversation-a", model: "gpt-6-sol", effort: "high" },
  ]);

  // Reopened, both columns are back.
  await user.click(view.getByRole("combobox", { name: /GPT-6 Sol/ }));
  const again = await view.findByRole("dialog");
  expect(within(again).getByRole("group", { name: "Models" })).toBeTruthy();
  expect(thinking(again)).not.toBeNull();
});

test("Esc and a click outside close the popup without picking", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const view = render(<InComposer />, { wrapper });
  const user = userEvent.setup({ document });
  const trigger = await view.findByRole("combobox", { name: /GPT-6\.1 Terra/ });
  await user.click(trigger);
  await view.findByRole("dialog");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  await user.click(trigger);
  await view.findByRole("dialog");
  await user.click(view.getByRole("textbox", { name: "Message" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(writes).toEqual([]);
});

test("picking a model that takes no effort closes the popup", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { view, user, popup } = await openPicker(/GPT-6\.1 Terra/);
  await user.click(within(popup).getByRole("option", { name: "GPT-4o" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

test("a model only the public listing names, under a Claude plan, says it may not be covered", async () => {
  /*
   * The plan's own list is authoritative; a public-listing row under that account is not a promise.
   * #544: mark it, do not hide it and do not call it covered.
   */
  const account = {
    id: "plan-1",
    label: "Claude plan",
    via: "subscription" as const,
    provider: "claude-code",
    modelsListed: true,
  };
  const model = {
    id: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    vendor: "anthropic",
    provider: "anthropic",
    account: {
      id: account.id,
      label: account.label,
      via: "subscription" as const,
    },
  };
  const view = render(
    <ModelPicker
      catalogue={{
        ...catalogue,
        accounts: [account],
        default: model.id,
        models: [model],
      }}
      onChange={() => {}}
      value={{ model: model.id, effort: null, accountId: account.id }}
    />,
  );
  const popup = await openStandalone(view, "Model: Claude Haiku 5.5");
  const row = within(popup).getByRole("option", {
    name: /Claude Haiku 5.5/,
  });
  expect(row.getAttribute("aria-disabled")).toBeNull();
  expect(row.textContent).toContain("May not be in your plan");
});
