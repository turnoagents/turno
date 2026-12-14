import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { AccountsPanel } from "@/components/accounts/accounts-panel";
import i18n from "@/i18n";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * BETA-UX-2 #10, rendered: in the personal edition, with no account of the person's own and an AI
 * already answering on this computer, "My AI accounts" says that — never "the company's AI", which
 * was the sentence the CEO saw contradicting "Conectar uma IA: concluído" on the same screen.
 *
 * Rendered rather than read as source text because the bug was in which branch the string sat in,
 * not in the string: both sentences existed and the wrong one was chosen.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();

beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
  });
  void i18n.changeLanguage("en");
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "personal",
    workspaceMode: "solo",
  });
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

function serve(modelReady: boolean) {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.endsWith("/providers")) return Response.json({ providers: [] });
      if (path.endsWith("/model-accounts"))
        return Response.json({ accounts: [], strategies: {} });
      if (path.endsWith("/api/setup"))
        return Response.json({
          checklist: {
            audience: "admin",
            rows: [
              {
                id: "model",
                scope: "deployment",
                title: "AI model",
                required: true,
                status: modelReady ? "ready" : "needs_setup",
                ready: modelReady,
                detail: "",
                fix: null,
              },
            ],
          },
        });
      if (path.endsWith("/usage")) return Response.json({});
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
}

const draw = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <AccountsPanel scope="me" />
    </QueryClientProvider>,
  );

test("with an AI answering here, the empty state says so and never mentions a company", async () => {
  serve(true);
  const view = draw();
  await view.findByText("No account of yours yet.");
  expect(view.container.textContent).toContain(
    "Your agents already answer with the AI set up on this computer. Add an account to use your own.",
  );
  expect(view.container.textContent).not.toContain("company's AI");
});

test("with no AI at all, it still asks for one", async () => {
  serve(false);
  const view = draw();
  await view.findByText("No account of yours yet.");
  expect(view.container.textContent).toContain(
    "Add an AI account so your agents can work.",
  );
  expect(view.container.textContent).not.toContain(
    "already answer with the AI set up",
  );
});
