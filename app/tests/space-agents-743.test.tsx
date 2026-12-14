import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  GroupPeopleButton,
  GroupPeoplePanel,
} from "@/components/channels/group-people";
import { settleReactWork } from "./settle-react-work";

/**
 * #743: who started a Space adds and takes out agents from its people panel (Figma "Espaços ·
 * adicionar e tirar agente", quadros 5b e 5c). Add lists only the person's agents not there yet;
 * Remove asks on the row first; the last agent cannot be taken out; a guest sees neither.
 */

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

const ATLAS = { id: "a1", name: "Atlas" };
const LEDGER = { id: "a2", name: "Ledger" };
const IRIS = { id: "a3", name: "Iris" };

let bots: { id: string; name: string }[] = [];
const requests: string[] = [];
function serving(initial: typeof bots, creator = "me") {
  bots = initial;
  requests.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      requests.push(`${method} ${url} ${init?.body ?? ""}`);
      if (method === "POST" && url.endsWith("/agents")) {
        const ids = JSON.parse(String(init?.body)).agentIds as string[];
        bots = [
          ...bots,
          ...[ATLAS, LEDGER, IRIS].filter((agent) => ids.includes(agent.id)),
        ];
      }
      if (method === "DELETE") {
        const id = url.split("/").pop();
        bots = bots.filter((bot) => bot.id !== id);
      }
      return Response.json({
        channel: { id: "space-1", agentIds: bots.map((bot) => bot.id) },
      });
    }
    if (url === "/api/me")
      return Response.json({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    if (url === "/api/agents")
      return Response.json({
        agents: [ATLAS, LEDGER, IRIS].map((agent) => ({
          ...agent,
          title: `${agent.name} title`,
        })),
      });
    return Response.json({
      bots,
      mentionOnly: true,
      people: [
        {
          userId: creator,
          email: `${creator}@example.test`,
          name: null,
          creator: true,
        },
        ...(creator === "me"
          ? []
          : [
              {
                userId: "me",
                email: "me@example.test",
                name: null,
                creator: false,
              },
            ]),
      ],
      messages: [],
    });
  }) as unknown as typeof fetch;
}

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <GroupPeopleButton channelId="space-1" />
      <GroupPeoplePanel channelId="space-1" />
    </QueryClientProvider>,
  );
  return view;
}

/** The panel opens from the top bar's people button. */
async function open(view: ReturnType<typeof draw>) {
  fireEvent.click(await view.findByRole("button", { name: /people|person/ }));
  return view;
}

test("the creator adds one of their agents that is not in the space yet", async () => {
  serving([ATLAS, LEDGER]);
  const view = await open(draw());
  fireEvent.click(await view.findByRole("button", { name: "Add agent" }));
  const picker = await view.findByTestId("space-add-agent");
  await waitFor(() => expect(picker.textContent).toContain("Iris"));
  // Agents already here are not offered again.
  expect(view.queryByRole("button", { name: "Add Atlas" })).toBeNull();
  expect(picker.textContent).toContain(
    "Only agents you use. Up to 20 per space.",
  );
  fireEvent.click(view.getByRole("button", { name: "Add Iris" }));
  await waitFor(() =>
    expect(requests).toContain(
      'POST /api/channels/space-1/agents {"agentIds":["a3"]}',
    ),
  );
  await waitFor(() => expect(picker.textContent).toContain("Added"));
});

test("the search keeps only matching agents", async () => {
  serving([ATLAS]);
  const view = await open(draw());
  fireEvent.click(await view.findByRole("button", { name: "Add agent" }));
  await view.findByRole("button", { name: "Add Iris" });
  const search = view.getByRole("textbox", { name: "Search agents" });
  // The document exists only after happy-dom registers, so user-event is told which one.
  const user = userEvent.setup({ document });
  await user.type(search, "led");
  expect(view.getByRole("button", { name: "Add Ledger" })).toBeTruthy();
  expect(view.queryByRole("button", { name: "Add Iris" })).toBeNull();
  await user.clear(search);
  await user.type(search, "zzz");
  expect(view.getByText("No agent with that name.")).toBeTruthy();
});

test("taking an agent out asks on its row, Cancel keeps it, and the second answer removes it", async () => {
  serving([ATLAS, LEDGER]);
  const view = await open(draw());
  fireEvent.click(await view.findByRole("button", { name: "Remove Ledger" }));
  const confirm = await view.findByTestId("space-remove-agent");
  expect(confirm.textContent).toContain("Remove Ledger from the space?");
  expect(confirm.textContent).toContain(
    "What it already said stays in the conversation.",
  );
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  expect(view.queryByTestId("space-remove-agent")).toBeNull();
  expect(requests).toEqual([]);

  fireEvent.click(view.getByRole("button", { name: "Remove Ledger" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Remove from space" }),
  );
  await waitFor(() =>
    expect(requests).toContain("DELETE /api/channels/space-1/agents/a2 "),
  );
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Remove Ledger" })).toBeNull(),
  );
});

test("the last agent has no Remove, and a guest can neither add nor remove", async () => {
  serving([ATLAS]);
  const view = await open(draw());
  await view.findByRole("button", { name: "Add agent" });
  expect(view.queryByRole("button", { name: "Remove Atlas" })).toBeNull();

  cleanup();
  serving([ATLAS, LEDGER], "owner");
  const guest = await open(draw());
  await guest.findByText("Ledger");
  expect(guest.queryByRole("button", { name: "Add agent" })).toBeNull();
  expect(guest.queryByRole("button", { name: "Remove Ledger" })).toBeNull();
});
