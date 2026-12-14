import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditableIdentity } from "@/components/agents/agent-profile";
import i18n from "@/i18n";
import type { AgentProfile } from "@/lib/agents/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

const oldFetch = globalThis.fetch;
const profile: AgentProfile = {
  id: "a1",
  name: "Ana",
  title: "Researcher",
  roleDescription: "Find things",
  avatarSeed: "seed",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
};
beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  globalThis.fetch = oldFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("blur saves queued edits without overwriting the previous field", async () => {
  const writes: Array<Record<string, unknown>> = [];
  globalThis.fetch = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      writes.push(body);
      return Response.json({ agent: { ...profile, ...body } });
    },
    { preconnect: oldFetch.preconnect },
  );
  const view = render(
    <QueryClientProvider client={queryClient}>
      <EditableIdentity profile={profile} />
    </QueryClientProvider>,
  );
  const name = view.getByLabelText("Name");
  const title = view.getByLabelText("Title");
  const user = userEvent.setup({ document });
  await user.clear(name);
  await user.type(name, "Bia");
  await user.tab();
  await user.clear(title);
  await user.type(title, "Engineer");
  await user.tab();
  await waitFor(() => expect(writes.length).toBe(2));
  expect(writes[1]?.name).toBe("Bia");
  expect(writes[1]?.title).toBe("Engineer");
});

test("the model row saves the agent's model and names the conversation's pick", async () => {
  queryClient.clear();
  const writes: Array<Record<string, unknown>> = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/models")
        return Response.json({
          provider: "openai",
          source: "openai",
          exposure: "all",
          default: "m1",
          choosable: true,
          models: [
            {
              id: "m1",
              label: "GPT One",
              provider: "openai",
              vendor: "openai",
            },
            {
              id: "m2",
              label: "GPT Two",
              provider: "openai",
              vendor: "openai",
            },
          ],
        });
      if (url === "/api/channels/c1/model")
        return Response.json({ model: "m2", effort: null });
      writes.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ agent: profile });
    },
    { preconnect: oldFetch.preconnect },
  );
  const { AgentModelRow } = await import("@/components/agents/agent-profile");
  const user = userEvent.setup({ document });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AgentModelRow
        profile={{
          ...profile,
          model: { provider: "openai", model: "m1", effort: null },
        }}
        channelId="c1"
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(view.container.textContent).toContain(
      "In this conversation: GPT Two",
    ),
  );
  await user.click(view.getByRole("button", { name: /Model/ }));
  await waitFor(() => expect(view.getByText("GPT Two")).toBeTruthy());
  await user.click(view.getByText("GPT Two"));
  await waitFor(() => expect(writes.length).toBe(1));
  expect(writes[0]?.model).toMatchObject({
    provider: "openai",
    model: "m2",
  });
});

test("with no model that can run, the agent's model row leads to connecting one, never naming the default", async () => {
  queryClient.clear();
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      if (String(input) === "/api/models")
        return Response.json({
          provider: "openai",
          source: "openai",
          exposure: "all",
          default: "gpt-6-astra",
          choosable: false,
          usable: false,
          models: [
            {
              id: "gpt-6-astra",
              label: "GPT-6 Astra",
              provider: "openai",
              vendor: "openai",
            },
          ],
        });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: oldFetch.preconnect },
  );
  const { AgentModelRow } = await import("@/components/agents/agent-profile");
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AgentModelRow profile={{ ...profile, model: null }} channelId="c1" />
    </QueryClientProvider>,
  );
  const link = await view.findByRole("link", { name: /Model.*Choose a model/ });
  expect(link.getAttribute("href")).toBe("/settings/ai");
  expect(link.textContent).not.toContain("GPT-6 Astra");
});

test("a backup's effort selector offers only what that model takes and saves the pick", async () => {
  queryClient.clear();
  const writes: Array<Record<string, unknown>> = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/models")
        return Response.json({
          provider: "openai",
          source: "openai",
          exposure: "all",
          default: "m1",
          choosable: true,
          models: [
            {
              id: "m1",
              label: "GPT One",
              provider: "openai",
              vendor: "openai",
              efforts: ["low", "high"],
            },
            {
              id: "m2",
              label: "GPT Two",
              provider: "openai",
              vendor: "openai",
              efforts: ["low", "high"],
            },
          ],
        });
      writes.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ agent: profile });
    },
    { preconnect: oldFetch.preconnect },
  );
  const { BackupModelsRow } = await import("@/components/agents/agent-profile");
  const user = userEvent.setup({ document });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BackupModelsRow
        profile={{
          ...profile,
          model: { provider: "openai", model: "m1", effort: null },
          fallback: {
            policy: "ask",
            order: [
              {
                provider: "openai",
                model: "m2",
                accountId: null,
                reasoningEffort: "low",
              },
            ],
          },
        }}
      />
    </QueryClientProvider>,
  );
  await user.click(view.getByRole("button", { name: /Backup models/ }));
  await waitFor(() => expect(view.getByText("Backup 1")).toBeTruthy());
  const efforts = view.getByRole("combobox", { name: "Effort" });
  await user.click(efforts);
  const listbox = await view.findByRole("listbox");
  const options = within(listbox)
    .getAllByRole("option")
    .map((option) => option.textContent);
  expect(options).toContain("High");
  expect(options).not.toContain("Max");
  await user.click(within(listbox).getByRole("option", { name: "High" }));
  await waitFor(() => expect(writes.length).toBe(1));
  expect(writes[0]?.fallback).toMatchObject({
    policy: "ask",
    order: [{ model: "m2", reasoningEffort: "high" }],
  });
});

test("an empty name is rejected before a request", async () => {
  let writes = 0;
  globalThis.fetch = Object.assign(
    async () => {
      writes++;
      return new Response();
    },
    { preconnect: oldFetch.preconnect },
  );
  const view = render(
    <QueryClientProvider client={queryClient}>
      <EditableIdentity profile={profile} />
    </QueryClientProvider>,
  );
  const name = view.getByLabelText("Name");
  const user = userEvent.setup({ document });
  await user.clear(name);
  await user.tab();
  expect(view.getByRole("alert")).toBeTruthy();
  expect(writes).toBe(0);
});
