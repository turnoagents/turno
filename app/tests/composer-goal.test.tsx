import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ConversationGoal,
  MoreMenu,
} from "@/components/channels/composer/bar-extras";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

type Call = { method: string; body: unknown };

/** A server holding one conversation; `refuse` makes the PATCH answer 400. */
function serve(initialGoal: string | null, refuse = false) {
  const calls: Call[] = [];
  let goal = initialGoal;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/goal") && method === "PATCH") {
      const body = JSON.parse(String(init?.body));
      calls.push({ method, body });
      if (refuse)
        return new Response(JSON.stringify({ error: "Too long." }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      goal = body.goal;
      return Response.json({ goal });
    }
    return Response.json({
      channel: {
        id: "c1",
        name: "c",
        agentIds: [],
        threadId: "t",
        active: true,
        lastMessageAt: null,
        goal,
      },
    });
  }) as typeof fetch;
  return calls;
}

function mount() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ConversationGoal channelId="c1" />
    </QueryClientProvider>,
  );
  return () =>
    document.querySelector('[data-slot="composer-goal"]') as HTMLElement;
}

const body = () => within(document.body);

/*
 * THE EMPTY CHIP IS AN ICON, NOT A WORD. On the message bar its label competed with the message
 * being written, so the CEO asked for the icon alone with the words in a tooltip and an `aria-label`
 * for anyone who never hovers. The test therefore reads the label and the tooltip, not the text.
 */
test("empty chip is an icon named Objective; saving shows the text as filled and PATCHes the server; clearing sends null", async () => {
  const calls = serve(null);
  const chip = mount();
  const user = userEvent.setup({ document: window.document });
  await body().findByLabelText("Objective");
  expect(chip().textContent).toBe("");
  expect(chip().getAttribute("data-filled")).toBeNull();

  await user.click(chip());
  expect(
    await body().findByText(
      "The end state this conversation should reach. The agent works until it gets there, and at the end it or you marks it done.",
    ),
  ).toBeTruthy();
  await user.type(await body().findByRole("textbox"), "  Fechar o relatório ");
  await user.click(body().getByRole("button", { name: "Save" }));
  await body().findByText("Fechar o relatório");
  expect(chip().getAttribute("data-filled")).toBe("true");
  expect(calls).toEqual([
    { method: "PATCH", body: { goal: "Fechar o relatório" } },
  ]);

  await user.click(chip());
  await user.click(await body().findByRole("button", { name: "Clear" }));
  // Empty again, so the words go back to the tooltip and the label.
  await body().findByLabelText("Objective");
  expect(calls[1]).toEqual({ method: "PATCH", body: { goal: null } });
});

test("a goal already on the conversation is what the chip shows", async () => {
  serve("Já salvo");
  mount();
  expect(await body().findByText("Já salvo")).toBeTruthy();
});

test("a refused save puts the old value back and shows the reason with the typed text kept", async () => {
  serve(null, true);
  const chip = mount();
  const user = userEvent.setup({ document: window.document });
  await body().findByLabelText("Objective");
  await user.click(chip());
  await user.type(await body().findByRole("textbox"), "Texto novo");
  await user.click(body().getByRole("button", { name: "Save" }));
  const alert = await body().findByRole("alert");
  expect(alert.textContent).toBeTruthy();
  expect(chip().getAttribute("data-filled")).toBeNull();
  expect(
    ((await body().findByRole("textbox")) as HTMLTextAreaElement).value,
  ).toBe("Texto novo");
});

/*
 * ON A PHONE THE GOAL LIVES IN THE "+" MENU. Choosing it used to leave the menu open underneath the
 * goal popover. The menu must close first; the popover then opens beside the "+" and gives focus
 * back to it when it closes.
 */
test("choosing Objective in the + menu closes the menu, opens the goal popover, and focus returns to the +", async () => {
  serve(null);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MoreMenu>
        <ConversationGoal bare channelId="c1" />
      </MoreMenu>
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document: window.document });
  const plus = body().getByLabelText("More message options");
  const menu = () => document.querySelector('[data-slot="popover-content"]');
  await user.click(plus);
  const row = await body().findByRole("button", { name: "Objective" });
  expect(plus.getAttribute("aria-expanded")).toBe("true");

  await user.click(row);
  const dialog = await body().findByRole("dialog", {
    name: "Conversation goal",
  });
  expect(dialog).toBeTruthy();
  // The menu is closed: the "+" says so and nothing but the goal popover is open.
  expect(plus.getAttribute("aria-expanded")).toBe("false");
  const open = [
    ...document.querySelectorAll('[data-slot="popover-content"]'),
  ].filter(
    (el) =>
      !el.hasAttribute("hidden") && el.getAttribute("data-closed") === null,
  );
  expect(open).toHaveLength(1);
  expect(open[0]).toBe(dialog);
  expect(menu()).toBeTruthy();
  // The menu's own close must not pull the focus back to the "+" once the popover has it.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(dialog.contains(document.activeElement)).toBe(true);

  await user.keyboard("{Escape}");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(document.activeElement).toBe(plus);
});
