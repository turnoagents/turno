import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { deploymentKeys } from "@/lib/deployment/queries";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

/*
 * #293, lote 9. Every app in the New agent sheet wears its own mark, resolved the way the approval
 * card and Connections resolve it (`VendorMark`), not the same plug for all of them. A brand is
 * drawn only where a mark is vendored in `shared/marks`; one with none says its initial, as
 * Connections does, and Routines draws the clock the Routines tab has.
 */
mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));
const { NewBotSheet } = await import("@/components/agents/new-bot-sheet");

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
const APPS = [
  { key: "gmail", displayName: "Gmail", logo: null, account: "person" },
  {
    key: "google_calendar",
    displayName: "Google Calendar",
    logo: null,
    account: "person",
  },
  {
    key: "parallel",
    displayName: "Parallel Search",
    logo: null,
    account: "deployment",
  },
  {
    key: "sharepoint",
    displayName: "Microsoft SharePoint",
    logo: null,
    account: "person",
  },
  // An app no mark is vendored for: it says its initial, in the same box a mark fills.
  {
    key: "acme-intranet",
    displayName: "Acme Intranet",
    logo: null,
    account: "person",
  },
  {
    key: "routines",
    displayName: "Routines",
    logo: null,
    account: "deployment",
  },
];

beforeEach(() => {
  global.fetch = Object.assign(
    async (path: Parameters<typeof fetch>[0]) => {
      if (path === "/api/agents/capabilities")
        return Response.json({
          capabilities: { builtInAvailable: true, isolationAvailable: false },
        });
      if (path === "/api/admin/enterprise/me")
        return Response.json({
          capabilities: { isolatedComputers: false },
          enforced: true,
        });
      if (path === "/api/plugins/giveable")
        return Response.json({ apps: APPS });
      if (path === "/api/plugins")
        return Response.json({
          catalogue: [],
          skills: [],
          servers: APPS.map((app) => ({
            id: app.key,
            title: app.displayName,
            logo: null,
          })),
        });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

function draw(edition: "team" | "personal") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), { edition });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <NewBotSheet onClose={() => {}} onCreated={() => {}} open />
      ),
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** The rows of the "Apps it can use" list, by app name, in either edition. */
async function rows(edition: "team" | "personal") {
  const view = draw(edition);
  await view.findByText("Apps it can use");
  await view.findByText("Gmail");
  const names = [
    "Gmail",
    "Google Calendar",
    "Parallel Search",
    "Microsoft SharePoint",
    "Routines",
  ];
  return {
    view,
    row: (name: string) => {
      const text = view.getByText(name);
      return text.closest("li, div.flex.flex-wrap") as HTMLElement;
    },
    names,
  };
}

for (const edition of ["team", "personal"] as const) {
  test(`${edition}: Gmail, Google Calendar, Parallel and SharePoint draw their own mark, not the plug`, async () => {
    const { row } = await rows(edition);
    for (const [name, mark] of [
      ["Gmail", "Gmail"],
      ["Google Calendar", "Google Calendar"],
      ["Parallel Search", "Parallel Search"],
      ["Microsoft SharePoint", "Microsoft SharePoint"],
    ] as const) {
      const item = row(name);
      const drawn = item.querySelector(`[data-mark="${mark}"]`);
      expect(drawn, name).not.toBeNull();
      expect(drawn?.getAttribute("src") ?? "", name).toContain(
        "data:image/svg+xml,",
      );
      expect(item.querySelector(".tabler-icon-plug"), name).toBeNull();
    }
    expect(row("Gmail").querySelector("[data-mark]")?.getAttribute("src")).toBe(
      "data:image/svg+xml,gmail",
    );
  });

  test(`${edition}: an app with no mark says its initial, and Routines draws the Routines tab's icon, each in the box a mark fills`, async () => {
    const { row } = await rows(edition);
    const acme = row("Acme Intranet");
    expect(acme.querySelector("[data-mark]")).toBeNull();
    expect(acme.querySelector(".tabler-icon-plug")).toBeNull();
    const initial = within(acme).getByText("A");
    // The same 20 px box as the mark, with the letter centred in it, so the names line up.
    expect(initial.className).toContain("size-5");
    expect(initial.className).toContain("place-items-center");
    expect(row("Gmail").querySelector("[data-mark]")?.className).toContain(
      "size-5",
    );
    const routines = row("Routines");
    expect(routines.querySelector("[data-mark]")).toBeNull();
    expect(routines.querySelector(".tabler-icon-plug")).toBeNull();
    // The clock, in the same box (the checkbox in the team list has its own svg).
    const clock = routines.querySelector(".place-items-center.size-5 svg");
    expect(clock).not.toBeNull();
  });
}
