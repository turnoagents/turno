import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { SetupSections } from "@/components/bot-profile/setup";
import i18n from "@/i18n";
import { agentFormSchema } from "@/lib/agents/form";
import type { AgentProfile } from "@/lib/agents/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The Instructions row belongs to every Bot now (#232, decision 1).
 *
 * It used to appear only for the personal starter: `SetupSections` filtered it out unless the profile
 * carried a string. The importer needs a place for a long AGENTS.md, so a plain built-in Bot shows the
 * row too, and the text it saves is not the 1000-character role description.
 */

const originalFetch = globalThis.fetch;
let patched: unknown[] = [];

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  patched = [];
});
afterAll(async () => {
  await settleReactWork();
  // Back to the suite's default: the next file may not choose a language, and a Portuguese
  // catalog left behind makes its English assertions fail (#232, REVIEW item 18).
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

function serve() {
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const request =
        input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(request.url, "http://localhost");
      if (url.pathname === "/api/capabilities")
        return Response.json({ edition: "team", botComputers: true });
      if (url.pathname === "/api/agents/ana" && request.method === "PATCH") {
        const body = await request.json().catch(() => null);
        patched.push(body);
        return Response.json({ agent: agent });
      }
      if (url.pathname === "/api/admin/enterprise/me")
        return Response.json({
          capabilities: { isolatedComputers: false },
          role: "member",
        });
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
}

const agent = {
  id: "ana",
  name: "Ana",
  title: "Analista",
  roleDescription: "Prepara relatórios semanais.",
  avatarSeed: "turno3:circle:calm:none:violet:none:carvao",
  visibility: "private",
  systemOwned: false,
  hidden: false,
  pinned: false,
  endpoint: null,
  isolated: false,
  hasAuth: false,
  hasCallbackToken: false,
  instructions: null,
  canManage: true,
  mine: true,
  builtIn: false,
  isolationActive: false,
  isolationOffReason: null,
} satisfies AgentProfile;

test("an agent that is not the starter still has an Instructions row", async () => {
  serve();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <SetupSections agent={agent} />
    </QueryClientProvider>,
  );
  const row = await view.findByText("Instructions");
  fireEvent.click(row);
  const textarea = await within(document.body).findByRole("textbox", {
    name: "Instructions",
  });
  expect((textarea as HTMLTextAreaElement).value).toBe("");
});

test("the form accepts 20.000 characters and refuses 20.001 with a clear sentence", () => {
  const base = {
    name: "Ana",
    title: "Analista",
    roleDescription: "Prepara relatórios semanais.",
    visibility: "private" as const,
    endpoint: "",
    authValue: "",
  };
  const accepted = agentFormSchema.safeParse({
    ...base,
    instructions: "x".repeat(20000),
  });
  expect(accepted.success).toBe(true);
  const refused = agentFormSchema.safeParse({
    ...base,
    instructions: "x".repeat(20001),
  });
  expect(refused.success).toBe(false);
  if (!refused.success)
    expect(refused.error.issues[0]?.message).toBe(
      "Instructions must be 20.000 characters or fewer.",
    );
});
