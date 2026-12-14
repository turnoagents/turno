import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BusinessPage } from "@/components/edition/business-page";
import { icons } from "@/lib/icons";
import type { Surface } from "@/lib/surfaces";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const surfaces: readonly Surface[] = [
  {
    id: "sales",
    label: "Sales dashboard",
    description: "Pipeline and the month's target.",
    icon: icons.workspace.surfaces,
    to: "/projects",
    updatedAt: "2026-11-20T08:40:00-03:00",
    pinned: true,
  },
  {
    id: "brand",
    label: "Brand manual",
    description: "Colours, type and approved logos.",
    icon: icons.workspace.folder,
    to: "/library",
  },
];

function draw(shown: readonly Surface[] = surfaces) {
  const root = createRootRoute({
    component: () => <BusinessPage surfaces={shown} />,
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/business"] }),
  });
  return render(<RouterProvider router={router as never} />);
}

test("draws one card per area, with its description and its update", async () => {
  const view = draw();
  const cards = await view.findAllByTestId("business-area");
  expect(cards).toHaveLength(2);
  expect(cards[0]?.textContent).toContain("Sales dashboard");
  expect(cards[0]?.textContent).toContain("Pipeline and the month's target.");
  expect(cards[0]?.textContent).toContain("Updated");
  expect(cards[0]?.getAttribute("href")).toBe("/projects");
});

test("Pinned keeps only the pinned area, and All brings the rest back", async () => {
  const view = draw();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await view.findAllByTestId("business-area");
  await user.click(view.getByRole("button", { name: "Pinned areas" }));
  expect(view.getAllByTestId("business-area")).toHaveLength(1);
  expect(view.getByTestId("business-area").textContent).toContain(
    "Sales dashboard",
  );
  await user.click(view.getByRole("button", { name: "All areas" }));
  expect(view.getAllByTestId("business-area")).toHaveLength(2);
});

test("search narrows by name and description, and says when nothing matches", async () => {
  const view = draw();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await view.findAllByTestId("business-area");
  await user.type(view.getByLabelText("Search areas"), "logos");
  expect(view.getAllByTestId("business-area")).toHaveLength(1);
  expect(view.getByTestId("business-area").textContent).toContain(
    "Brand manual",
  );
  await user.clear(view.getByLabelText("Search areas"));
  await user.type(view.getByLabelText("Search areas"), "zzz");
  expect(view.queryAllByTestId("business-area")).toHaveLength(0);
  expect(view.getByText("No area matches your search.")).toBeTruthy();
});

test("New area says where a new area comes from", async () => {
  const view = draw();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.click(await view.findByRole("button", { name: "New area" }));
  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain(
    "Areas come from each client's configuration.",
  );
  expect(view.getByRole("button", { name: "Got it" })).toBeTruthy();
});

test("with no area, Talk to us opens the sales form on our site", async () => {
  const view = draw([]);
  const link = await view.findByRole("link", { name: "Talk to us" });
  expect(link.getAttribute("href")).toContain("turnoagents.com");
  expect(link.getAttribute("href")).toContain("#conversa");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(view.queryByTestId("business-new-area")).toBeNull();
});
