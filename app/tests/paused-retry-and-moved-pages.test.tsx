import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { RunStatusRow } from "@/components/channels/run-status";
import { settleReactWork } from "./settle-react-work";

/**
 * #384, N9 — "Try again" on a paused Bot.
 *
 * The line above the composer offers a retry for a failed, timed-out or cancelled Hermes run. On a
 * paused Bot that retry could only be refused: the server answers 409 `agent_paused`, so the screen
 * sent a request it knew would fail and left a failed request in the console. The retry is now the
 * action that makes it possible — Resume — and, where nothing can lift the pause, a sentence saying
 * why instead of a button.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function row(props: {
  status?: "failed" | "timeout" | "cancelled";
  paused?: boolean;
  onResume?: () => void;
}) {
  const retries: string[] = [];
  const resumes: string[] = [];
  const view = render(
    <RunStatusRow
      onResume={
        props.onResume ??
        (() => {
          resumes.push("resume");
        })
      }
      onRetry={() => {
        retries.push("retry");
      }}
      paused={props.paused}
      status={props.status ?? "failed"}
    />,
  );
  return { view, retries, resumes };
}

describe("the retry line on a paused Bot (#384, N9)", () => {
  test("a paused Bot offers Resume instead of a retry that can only be refused", async () => {
    const { view, retries, resumes } = row({ paused: true });
    const user = userEvent.setup({ document: view.container.ownerDocument });

    expect(view.queryByRole("button", { name: "Try again" })).toBeNull();
    const resume = view.getByRole("button", { name: "Agent paused. Resume?" });
    await user.click(resume);

    expect(resumes).toEqual(["resume"]);
    expect(retries).toEqual([]);
  });

  test("a Bot that is not paused keeps the plain retry", async () => {
    const { view, retries, resumes } = row({});
    const user = userEvent.setup({ document: view.container.ownerDocument });

    expect(
      view.queryByRole("button", { name: "Agent paused. Resume?" }),
    ).toBeNull();
    await user.click(view.getByRole("button", { name: "Try again" }));

    expect(retries).toEqual(["retry"]);
    expect(resumes).toEqual([]);
  });

  test("paused with no way to lift it here: the reason, and no button at all", () => {
    const view = render(
      <RunStatusRow onRetry={() => {}} paused status="failed" />,
    );
    expect(view.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      view.queryByRole("button", { name: "Agent paused. Resume?" }),
    ).toBeNull();
    expect(view.getByText("Not sent: agent paused")).toBeTruthy();
  });

  test("the running states that offer no retry are unchanged", () => {
    const view = render(<RunStatusRow paused status="waiting_approval" />);
    expect(view.queryByRole("button")).toBeNull();
  });
});

/**
 * #384, N8 — a page opened from a bookmark says why it cannot be shown.
 *
 * `/admin/enterprise` used to redirect to `/admin` with no word about it, so a link looked like it
 * did nothing. It now draws a signpost: where the sections went, and the way back.
 */
describe("/admin/enterprise as a signpost (#384, N8)", () => {
  async function draw() {
    const { Route } = await import("@/routes/_authed/admin/enterprise");
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const root = createRootRoute();
    const enterprise = (
      Route as unknown as { update: (options: unknown) => unknown }
    ).update({
      id: "/admin/enterprise",
      path: "/admin/enterprise",
      getParentRoute: () => root,
    });
    const admin = createRoute({
      getParentRoute: () => root,
      path: "/admin",
      component: () => null,
    });
    const router = createRouter({
      routeTree: root.addChildren([enterprise as never, admin]),
      history: createMemoryHistory({
        initialEntries: ["/admin/enterprise"],
      }),
    });
    const view = render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    return { view, router };
  }

  test("it stays on the page and says where the controls went", async () => {
    const { view, router } = await draw();
    expect(
      await view.findByRole("heading", { name: "Enterprise" }),
    ).toBeTruthy();
    expect(view.getByText("Enterprise has moved")).toBeTruthy();
    // It did NOT bounce: the address is still the one that was opened.
    expect(router.state.location.pathname).toBe("/admin/enterprise");
  });

  test("it offers the way back to Administration", async () => {
    const { view, router } = await draw();
    const user = userEvent.setup({ document: view.container.ownerDocument });
    const back = await view.findByRole("button", {
      name: "Back to Administration",
    });
    await user.click(back);
    expect(router.state.location.pathname).toBe("/admin");
  });
});
