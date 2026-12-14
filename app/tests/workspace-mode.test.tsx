import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { FirstRunStage } from "@/components/first-run/stage";
import { ModeStep } from "@/components/first-run/mode-step";
import {
  type DeploymentCapabilities,
  deploymentKeys,
  workspaceModeOf,
} from "@/lib/deployment/queries";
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

test("a server that does not say reads as a company, and a personal edition as solo", () => {
  expect(workspaceModeOf(undefined)).toBe("company");
  expect(workspaceModeOf({ edition: "team" })).toBe("company");
  expect(workspaceModeOf({ edition: "personal" })).toBe("solo");
  expect(workspaceModeOf({ edition: "team", workspaceMode: "solo" })).toBe(
    "solo",
  );
  expect(
    workspaceModeOf({ edition: "personal", workspaceMode: "company" }),
  ).toBe("company");
});

test("Just me saves solo and goes on, even while the server has no such route yet (404)", async () => {
  const bodies: unknown[] = [];
  global.fetch = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(init?.body ? JSON.parse(String(init.body)) : null);
      return Response.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData<DeploymentCapabilities>(deploymentKeys.capabilities(), {
    edition: "team",
  } as DeploymentCapabilities);
  const next = mock(() => undefined);
  const view = render(
    <QueryClientProvider client={client}>
      <FirstRunStage
        label="Step"
        onSkip={() => undefined}
        progress={1}
        skipLabel="Finish later"
      >
        <ModeStep onNext={next} />
      </FirstRunStage>
    </QueryClientProvider>,
  );
  fireEvent.click(await view.findByRole("button", { name: /^Just me/ }));
  await waitFor(() => expect(next).toHaveBeenCalledTimes(1));
  expect(bodies).toContainEqual({ mode: "solo" });
  expect(
    client.getQueryData<DeploymentCapabilities>(deploymentKeys.capabilities())
      ?.workspaceMode,
  ).toBe("solo");
});
