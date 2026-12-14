import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { MemorySources } from "@/components/memory/memory-tab";
import { settleReactWork } from "./settle-react-work";

/*
 * #326: an account whose 542 memories were imported into `personal_memories` opened on "Nothing
 * remembered yet" because the page drew only the Hermes profile files when the deployment offered
 * Hermes learning. The page has two sources; the database one must not disappear because the other
 * exists.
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

function servingBoth() {
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.startsWith("/api/memory"))
        return Response.json({
          memories: [
            {
              id: "imported-1",
              content: "Imported fact from the old account",
              provenance: "OpenBot memory",
              sourceId: null,
              enabled: true,
              reviewState: "confirmed",
              formedBy: "bot",
              formedByAgentId: "atlas",
              sourceApp: "OpenBot",
              sourceLink: null,
              observedAt: null,
              updatedAt: "2026-11-17T10:00:00.000Z",
            },
          ],
        });
      if (path.startsWith("/api/agents"))
        return Response.json({ agents: [{ id: "atlas", name: "Atlas" }] });
      if (path.endsWith("/api/learning/hermes/atlas/memories"))
        return Response.json({
          memories: [
            {
              id: "USER.md#0",
              file: "USER.md",
              text: "Profile fact",
              hash: "h1",
              legacyId: null,
            },
          ],
        });
      return Response.json({ error: "unexpected" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof global.fetch;
}

function draw(memory: boolean, hermes: boolean) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemorySources hermes={hermes} memory={memory} />
    </QueryClientProvider>,
  );
}

test("a deployment with both sources shows the imported memories and the profile files", async () => {
  servingBoth();
  const view = draw(true, true);
  expect(
    await view.findByText("Imported fact from the old account"),
  ).toBeTruthy();
  expect(await view.findByText("Profile fact")).toBeTruthy();
  expect(view.getByText("Your memories")).toBeTruthy();
  expect(view.getByText("Agent memory files")).toBeTruthy();
});

test("a memory whose old source is lowercase openbot names the product", async () => {
  const before = global.fetch;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.startsWith("/api/memory"))
        return Response.json({
          memories: [
            {
              id: "legacy-1",
              content: "A fact from the old source",
              provenance: "OpenBot memory",
              sourceId: null,
              enabled: true,
              reviewState: "confirmed",
              formedBy: "bot",
              formedByAgentId: "atlas",
              sourceApp: "openbot",
              sourceLink: null,
              observedAt: null,
              updatedAt: "2026-11-17T10:00:00.000Z",
            },
          ],
        });
      if (path.startsWith("/api/agents"))
        return Response.json({ agents: [{ id: "atlas", name: "Atlas" }] });
      return Response.json({ error: "unexpected" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof global.fetch;
  try {
    const view = draw(true, false);
    expect(await view.findByText(/From Turno/)).toBeTruthy();
    expect(view.container.textContent ?? "").not.toContain("openbot");
  } finally {
    global.fetch = before;
  }
});

test("a deployment with no database memory draws only the profile files", async () => {
  servingBoth();
  const view = draw(false, true);
  expect(await view.findByText("Profile fact")).toBeTruthy();
  expect(view.queryByText("Your memories")).toBeNull();
});
