import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { WorkLines } from "@/components/channels/work-line";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * The working line at the end of the conversation (#454 part B).
 *
 * The e2e proves it on the mounted app, with a real turn; here the pure drawing is pinned: the step,
 * the number, the clock that hides rather than lies on another device, writing taking the line away,
 * the group's names, and a hop that gave up.
 */

const originalFetch = global.fetch;

beforeAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.register({ url: "http://localhost/" });
  global.fetch = (async () =>
    new Response("{}", {
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  global.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function Wrap({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const ana = { id: "ana", name: "Ana" };
const ben = { id: "ben", name: "Ben" };

test("the step, its number and the clock, on one line", () => {
  const view = render(
    <Wrap>
      <WorkLines
        agent={ana}
        startedAt={Date.now() - 65_000}
        step={{
          label: "Searched the web",
          labelIsKey: true,
          actions: 3,
          kind: "tool",
        }}
      />
    </Wrap>,
  );
  expect(view.getByRole("status").textContent).toBe("Searched the web");
  expect(view.getByText(/step 3/)).toBeTruthy();
  expect(
    view.container.querySelector('[data-slot="work-line-time"]')?.textContent,
  ).toContain("1:05");
  // One agent: no name beside the label.
  expect(view.queryByText("Ana")).toBeNull();
});

test("no known start: Working…, no step and no clock", () => {
  const view = render(
    <Wrap>
      <WorkLines agent={ana} startedAt={null} step={null} />
    </Wrap>,
  );
  expect(view.getByRole("status").textContent).toBe("Working…");
  expect(
    view.container.querySelector('[data-slot="work-line-time"]'),
  ).toBeNull();
});

test("a known start without a step says Thinking…", () => {
  const view = render(
    <Wrap>
      <WorkLines agent={ana} startedAt={Date.now()} step={null} />
    </Wrap>,
  );
  expect(view.getByRole("status").textContent).toBe("Thinking…");
  expect(
    view.container.querySelector('[data-slot="work-line-time"]'),
  ).not.toBeNull();
});

test("writing takes the line away", () => {
  const view = render(
    <Wrap>
      <WorkLines
        agent={ana}
        startedAt={Date.now()}
        step={{
          label: "Writing…",
          labelIsKey: true,
          actions: 0,
          kind: "writing",
        }}
      />
    </Wrap>,
  );
  expect(view.container.querySelector('[data-slot="work-line"]')).toBeNull();
});

test("a group names each agent working, and a hop that gave up says so", () => {
  const view = render(
    <Wrap>
      <WorkLines
        agent={ana}
        hops={[
          { agent: ben, key: "hop-1", state: "queued" },
          { agent: ana, key: "hop-2", state: "failed" },
        ]}
        showNames
        startedAt={Date.now()}
        step={null}
      />
    </Wrap>,
  );
  expect(view.getAllByText("Ana").length).toBeGreaterThanOrEqual(1);
  expect(view.getByText("Ben")).toBeTruthy();
  expect(view.getByText("Didn't answer")).toBeTruthy();
  expect(view.getByText("Queued")).toBeTruthy();
});

test("the live reasoning opens under the line that carries it", () => {
  const view = render(
    <Wrap>
      <WorkLines
        agent={ana}
        reasoning={"Verificando a página\nA página foi aberta."}
        startedAt={Date.now()}
        step={{
          label: "Ligando a fonte à resposta",
          labelIsKey: false,
          actions: 1,
          kind: "reasoning",
        }}
      />
    </Wrap>,
  );
  const trigger = view.getByRole("button", {
    name: /Ligando a fonte à resposta/,
  });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(view.getByTestId("reasoning-steps").textContent).toContain(
    "Verificando a página",
  );
});
