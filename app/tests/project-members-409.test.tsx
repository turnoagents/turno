import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProjectDialog } from "@/components/projects/project-dialog";
import { ProjectPage } from "@/components/projects/project-page";
import { Toaster, toast } from "@/components/ui/toast";
import type {
  ProjectDetail,
  ProjectMember,
  ProjectSummary,
} from "@/lib/projects/queries";
import { queryClient } from "@/query-client";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => {
  cleanup();
  queryClient.clear();
  toast.close();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const project: ProjectDetail = {
  id: "project_1",
  name: "Website",
  icon: "rocket",
  description: "Launch the new site.",
  owner: { id: "user_1", name: "Ada Lovelace" },
  agentCount: 0,
  channelCount: 0,
  fileCount: 0,
  lastActivityAt: null,
  canManage: true,
  instructions: "",
  agents: [],
};

const ada: ProjectMember = {
  userId: "user_1",
  role: "owner",
  name: "Ada Lovelace",
  email: "ada@example.com",
  addedAt: "2026-11-20T10:00:00.000Z",
};
const grace: ProjectMember = {
  userId: "user_2",
  role: "member",
  name: "Grace Hopper",
  email: "grace@example.com",
  addedAt: "2026-11-21T10:00:00.000Z",
};

function serve({ canManage = true } = {}) {
  let members = [ada, grace];
  const writes: { method: string; path: string; body: unknown }[] = [];
  const searches: (string | null)[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost:3010").pathname;
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== "GET") writes.push({ method, path, body });
    if (path === "/api/projects/project_1/members") {
      if (method === "POST") {
        members = [
          ...members,
          { ...grace, userId: body.userId, name: "Alan Turing" },
        ];
        return Response.json(
          { member: { userId: body.userId } },
          { status: 201 },
        );
      }
      return Response.json({ members, canManage });
    }
    if (path.startsWith("/api/projects/project_1/members/")) {
      members = members.filter((m) => !path.endsWith(m.userId));
      return new Response(null, { status: 204 });
    }
    // An owner who is not an administrator: the admin list answers 403, only the project's route works.
    if (path === "/api/admin/people")
      return Response.json({ error: "forbidden" }, { status: 403 });
    if (path === "/api/projects/project_1/member-candidates") {
      const needle = new URL(String(input), "http://x").searchParams.get(
        "search",
      );
      searches.push(needle);
      return Response.json({
        candidates: [
          {
            id: "user_3",
            name: "Alan Turing",
            email: "alan@example.com",
            image: null,
          },
        ].filter(
          (c) => !needle || c.name.toLowerCase().includes(needle.toLowerCase()),
        ),
      });
    }
    if (path.endsWith("/channels") || path.endsWith("/files"))
      return Response.json({ channels: [], files: [], nextCursor: null });
    if (path.endsWith("/pages")) return Response.json({ pages: [] });
    if (path.endsWith("/boards")) return Response.json({ boards: [] });
    if (path === "/api/tasks") return Response.json({ tasks: [] });
    if (path === "/api/agents") return Response.json({ agents: [] });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  return { writes, searches };
}

async function draw(detail: ProjectDetail) {
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/projects",
    component: () => (
      <>
        <ProjectPage project={detail} />
        <Toaster />
      </>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/projects"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the owner sees the members with their role and can remove only a member", async () => {
  serve();
  const view = await draw(project);
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("tab", { name: /^Agents/ }));
  expect(await view.findByText("Grace Hopper")).toBeTruthy();
  expect(view.getByText("Members")).toBeTruthy();
  expect(view.getByText("Project owner")).toBeTruthy();
  expect(view.getByText("Member")).toBeTruthy();
  expect(
    view.getByRole("button", { name: "Remove Grace Hopper from this project" }),
  ).toBeTruthy();
  expect(
    view.queryByRole("button", {
      name: "Remove Ada Lovelace from this project",
    }),
  ).toBeNull();
  expect(
    view.getAllByRole("button", { name: "Add person" }).length,
  ).toBeGreaterThan(0);
});

test("somebody who cannot manage the project sees the list read-only", async () => {
  serve({ canManage: false });
  const view = await draw({ ...project, canManage: false });
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("tab", { name: /^Agents/ }));
  expect(await view.findByText("Grace Hopper")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Add person" })).toBeNull();
  expect(
    view.queryByRole("button", { name: /Remove .* from this project/ }),
  ).toBeNull();
});

test("removing a member is immediate and Undo adds them again, with no confirmation", async () => {
  const { writes } = serve();
  const view = await draw(project);
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("tab", { name: /^Agents/ }));
  await user.click(
    await view.findByRole("button", {
      name: "Remove Grace Hopper from this project",
    }),
  );
  expect(view.queryByText(/are you sure/i)).toBeNull();
  await waitFor(() =>
    expect(writes).toContainEqual({
      method: "DELETE",
      path: "/api/projects/project_1/members/user_2",
      body: undefined,
    }),
  );
  await waitFor(() => expect(view.queryByText("Grace Hopper")).toBeNull());
  expect(
    await view.findByText("Grace Hopper was removed from the project."),
  ).toBeTruthy();
  await user.click(await view.findByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      method: "POST",
      path: "/api/projects/project_1/members",
      body: { userId: "user_2" },
    }),
  );
});

test("an owner who is not an administrator picks from the project's own candidates route, with search", async () => {
  const { writes, searches } = serve();
  const view = await draw(project);
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: "Add person" }));
  const dialog = await view.findByRole("dialog");
  expect(await within(dialog).findByText("Alan Turing")).toBeTruthy();
  expect(within(dialog).queryByText("Grace Hopper")).toBeNull();
  expect(within(dialog).queryByText("Ada Lovelace")).toBeNull();
  await user.type(within(dialog).getByLabelText("Search people"), "ala");
  await waitFor(() => expect(searches).toContain("ala"));
  expect(await within(dialog).findByText("Alan Turing")).toBeTruthy();
  await user.click(
    within(dialog).getByRole("button", {
      name: "Add Alan Turing to this project",
    }),
  );
  await waitFor(() =>
    expect(writes).toContainEqual({
      method: "POST",
      path: "/api/projects/project_1/members",
      body: { userId: "user_3" },
    }),
  );
});

test("creating a project says who will see it; renaming one does not", async () => {
  serve();
  const created = render(
    <QueryClientProvider client={queryClient}>
      <ProjectDialog onOpenChange={() => {}} open />
    </QueryClientProvider>,
  );
  expect(
    await created.findByText(
      "Only you and the chosen agents see it. People join later.",
    ),
  ).toBeTruthy();
  cleanup();
  const edited = render(
    <QueryClientProvider client={queryClient}>
      <ProjectDialog
        onOpenChange={() => {}}
        open
        project={project as ProjectSummary}
      />
    </QueryClientProvider>,
  );
  await edited.findByText("Project settings");
  expect(
    edited.queryByText(
      "Only you and the chosen agents see it. People join later.",
    ),
  ).toBeNull();
});

test("a search with no result says so, and a long name keeps role and action on its row", async () => {
  serve();
  const view = await draw(project);
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: "Add person" }));
  const dialog = await view.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("Search people"), "zzz");
  expect(await within(dialog).findByText("No one found")).toBeTruthy();
  expect(
    within(dialog).queryByRole("button", { name: /Add .* to this project/ }),
  ).toBeNull();
  cleanup();
  serve();
  const list = await draw(project);
  const listUser = userEvent.setup({ document });
  await listUser.click(list.getByRole("tab", { name: /^Agents/ }));
  const row = (await list.findByText("Grace Hopper")).closest(
    '[data-slot="item"]',
  );
  expect(row?.className).toContain("flex-nowrap");
  expect(row?.querySelector('[data-slot="item-content"]')?.className).toContain(
    "min-w-0",
  );
});
