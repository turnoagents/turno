import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { appConfig } from "@/lib/generated/application-config";
import { upstreamNameOnScreen } from "./support/upstream-name";

/**
 * The deployment's product name is configuration, so no screen may say the upstream one. Each
 * real screen below is drawn in its failing and its empty state, which is where a sentence written
 * with the upstream name hides ("OpenBot couldn't load ..."), and everything a person reads, text
 * and spoken attributes alike, is checked.
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3000/" });
  // The auth client reads the page's address when it is first imported.
  await import("@/lib/auth/client");
});
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

/**
 * Every screen the app has: each route file under `src/routes/_authed`, drawn as its own root. A
 * screen that reads its route's params draws the router's error screen instead, which is read too.
 */
const ROUTES = [
  ...Array.from(
    new Bun.Glob("**/*.tsx").scanSync({
      cwd: new URL("../src/routes/_authed", import.meta.url).pathname,
    }),
  )
    .sort()
    .map((file) => `_authed/${file}`),
  "sign.tsx",
];

type Mode = "failing" | "empty";

function serve(mode: Mode) {
  global.fetch = (async () =>
    mode === "failing"
      ? new Response(null, { status: 500 })
      : new Response(JSON.stringify({}), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch;
}

function draw(component: unknown) {
  const rootRoute = createRootRoute({ component: component as never });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the product is named Turno here, the way the package says", () => {
  expect(appConfig.brand.productName).toBe("Turno");
});

for (const mode of ["failing", "empty"] as const) {
  for (const file of ROUTES) {
    test(`${file} says no upstream name while ${mode}`, async () => {
      const module = (await import(`../src/routes/${file}`)) as {
        Route?: { options?: { component?: unknown } };
      };
      const component = module.Route?.options?.component;
      if (!component) return;
      serve(mode);
      const view = draw(component);
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(upstreamNameOnScreen(view.container)).toEqual([]);
    });
  }
}

test("the check itself reads text and spoken attributes", () => {
  const holder = document.createElement("div");
  holder.innerHTML =
    '<p>Ask OpenBot</p><button aria-label="Back to OpenBot"></button><input placeholder="OpenBot"><p>Turno</p><p data-source-app>OpenBot</p>';
  expect(upstreamNameOnScreen(holder)).toEqual([
    "text: Ask OpenBot",
    "aria-label: Back to OpenBot",
    "placeholder: OpenBot",
  ]);
});
