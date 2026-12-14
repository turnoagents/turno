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
import type { ReactNode } from "react";
import {
  ConnectHero,
  ConnectWaitDialog,
} from "@/components/plugins/connect-hero";
import { settleReactWork } from "./settle-react-work";

/**
 * #271: the same connection header in every place that starts a consent.
 *
 * The reference is the CEO's "Conectar Cloudflare" dialog: two marks joined by a dotted line, the
 * app's own sentence about what the Bot gains, and one waiting state with a way out. The line is
 * motion only while a consent is open, and the summary comes from the catalogue rather than from a
 * sentence put together here.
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

const catalogue = [
  { key: "gmail-mcp", title: "Gmail", summary: "Read your email." },
  {
    key: "github-mcp",
    title: "GitHub",
    summary: "Work with your repositories.",
  },
];

function page(servers: { id: string; summary: string }[] = []) {
  global.fetch = (async () =>
    Response.json({
      catalogue,
      servers,
      skills: [],
      botsMayCallBack: true,
      redirectUri: null,
      composioConfigured: true,
      provider: "composio",
    })) as unknown as typeof fetch;
}

function draw(children: ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {children}
    </QueryClientProvider>,
  );
}

describe("the connection header", () => {
  test("draws both marks, the catalogue's sentence and the security line", async () => {
    page();
    const view = draw(
      <ConnectHero app={{ id: "gmail-mcp", name: "Gmail" }} waiting />,
    );

    expect(await view.findByText("Read your email.")).toBeTruthy();
    expect(
      view.getByText(
        "You sign in to Gmail in your browser. Turno never sees your password.",
      ),
    ).toBeTruthy();
    expect(view.getByText("Connect Gmail")).toBeTruthy();
    expect(view.container.querySelector("[data-connect-product]")).toBeTruthy();
    expect(
      view.container.querySelector("[data-testid='brand-mark']"),
    ).toBeTruthy();
    expect(view.container.querySelector("[data-connect-app]")).toBeTruthy();
  });

  test("animates the dotted line only while the consent is open", () => {
    page();
    const waiting = draw(
      <ConnectHero app={{ id: "gmail-mcp", name: "Gmail" }} waiting />,
    );
    const dots = waiting.container.querySelectorAll("[data-connect-dot]");
    expect(dots).toHaveLength(5);
    for (const dot of dots) {
      expect(dot.getAttribute("data-connect-dot")).toBe("waiting");
      expect(dot.className).toContain("motion-safe:animate-pulse");
    }
    cleanup();

    const idle = draw(
      <ConnectHero app={{ id: "gmail-mcp", name: "Gmail" }} waiting={false} />,
    );
    for (const dot of idle.container.querySelectorAll("[data-connect-dot]")) {
      expect(dot.getAttribute("data-connect-dot")).toBe("idle");
      expect(dot.className).not.toContain("animate-pulse");
    }
  });

  test("falls back to a true sentence for an app with no summary", async () => {
    page();
    const view = draw(
      <ConnectHero app={{ id: "unknown-app", name: "Unknown" }} waiting />,
    );
    expect(
      await view.findByText("Turno gets the tools this account can access."),
    ).toBeTruthy();
  });

  test("reads the summary of an app this deployment added", async () => {
    page([{ id: "srv_notion", summary: "Plan and write in your own pages." }]);
    const view = draw(
      <ConnectHero app={{ id: "srv_notion", name: "Notion" }} waiting />,
    );
    expect(
      await view.findByText("Plan and write in your own pages."),
    ).toBeTruthy();
  });
});

describe("the waiting dialog", () => {
  test("names the app, shows the wait as a disabled state and cancels once", async () => {
    page();
    const user = userEvent.setup({ document });
    let cancelled = 0;
    const view = draw(
      <ConnectWaitDialog
        app={{ id: "gmail-mcp", name: "Gmail" }}
        onCancel={() => {
          cancelled += 1;
        }}
        open
      />,
    );

    const dialog = await view.findByRole("dialog", { name: "Connect Gmail" });
    expect(dialog).toBeTruthy();
    const waiting = view.getByRole("status");
    expect(waiting.textContent).toContain("Waiting for the browser…");

    await user.click(view.getByRole("button", { name: "Cancel" }));
    expect(cancelled).toBe(1);
  });

  test("closing with Escape is the same cancel", async () => {
    page();
    const user = userEvent.setup({ document });
    let cancelled = 0;
    draw(
      <ConnectWaitDialog
        app={{ id: "gmail-mcp", name: "Gmail" }}
        onCancel={() => {
          cancelled += 1;
        }}
        open
      />,
    );
    await user.keyboard("{Escape}");
    expect(cancelled).toBe(1);
  });
});
