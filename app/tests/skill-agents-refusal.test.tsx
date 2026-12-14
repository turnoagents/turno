import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "@/i18n";
import { agentKeys } from "@/lib/agents/queries";
import { SkillAgents } from "@/components/skills/skill-agents";

/*
 * A member installing a catalogue skill gets a 403 from the grants route. The panel used to print
 * the server's English sentence with the slug; it now names the skill in pt-BR and says who can
 * place it. The capture for this state is a visual twin of this test.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

test("a 403 on a catalogue skill reads in pt-BR with the skill's title", async () => {
  globalThis.fetch = Object.assign(
    async () =>
      Response.json(
        {
          error:
            "weekly-review-planning belongs to everyone. Only an admin can choose which agents use it.",
        },
        { status: 403 },
      ),
    { preconnect: originalFetch.preconnect },
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(agentKeys.list(false), [
    { id: "bot-1", name: "Agente R10", mine: true },
  ]);
  await i18n.changeLanguage("pt-BR");
  try {
    const view = render(
      <QueryClientProvider client={client}>
        <SkillAgents
          grantedTo={[]}
          shared
          slug="weekly-review-planning"
          title="Revisão semanal"
        />
      </QueryClientProvider>,
    );
    await userEvent
      .setup({ document })
      .click(await view.findByRole("button", { name: "Agente R10" }));
    expect(
      await view.findByText(
        "Revisão semanal é de todos. Só um administrador escolhe quais agentes a usam.",
      ),
    ).toBeTruthy();
    expect(
      view.queryByText(/weekly-review-planning belongs to everyone/),
    ).toBeNull();
  } finally {
    await i18n.changeLanguage("en");
  }
});
