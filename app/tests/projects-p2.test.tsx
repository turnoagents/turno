import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import type { ReactNode } from "react";
import { ProjectDialog } from "@/components/projects/project-dialog";
import { ProjectPage } from "@/components/projects/project-page";
import { ProjectUnavailablePage } from "@/components/projects/project-unavailable";
import { ProjectsSoonPage } from "@/components/projects/projects-nav";
import type { ChannelSummary } from "@/lib/channels/queries";
import type { ProjectDetail, ProjectFile } from "@/lib/projects/queries";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(() => GlobalRegistrator.unregister());
afterEach(cleanup);

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const detail: ProjectDetail = {
  id: "project_1",
  name: "Website",
  icon: "rocket",
  description: "Launch the new site.",
  owner: { id: "user_1", name: "Ada" },
  agentCount: 1,
  channelCount: 1,
  fileCount: 1,
  lastActivityAt: "2026-11-13T14:00:00.000Z",
  canManage: true,
  instructions: "Answer in Portuguese.",
  agents: [
    {
      id: "agent_1",
      name: "Ada",
      title: "Researcher",
      avatarSeed: "ada",
      avatarImageUrl: null,
    },
  ],
};

const channel: ChannelSummary = {
  id: "channel_1",
  name: "Ada",
  agentIds: ["agent_1"],
  threadId: "thread_1",
  active: true,
  lastMessageAt: null,
  summary: "Landing page",
  opening: "Let's plan the landing page",
  lastMessage: "Here is the draft.",
  lastMessageAgentId: "agent_1",
  createdAt: "2026-11-13T10:00:00.000Z",
  pinned: false,
  lastReadAt: null,
  canRename: true,
  projectId: null,
};

const file: ProjectFile = {
  id: "file_1",
  name: "brief.pdf",
  mimeType: "application/pdf",
  sizeBytes: 12_345,
  createdAt: "2026-11-13T11:00:00.000Z",
  channelId: "channel_1",
  channelName: "Landing page",
  uploadedBy: { id: "user_1", name: "Ada" },
};

function serve({
  project = detail,
  channels = [] as ChannelSummary[],
  choices = [channel],
  files = [file] as ProjectFile[],
} = {}) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost:3010").pathname;
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    writes.push({ method, path, body });
    if (path === "/api/agents") return Response.json({ agents: [] });
    if (path === `/api/projects/${project.id}/channels`)
      return Response.json({ channels, nextCursor: null });
    if (path === `/api/projects/${project.id}/files`)
      return Response.json({ files, nextCursor: null });
    if (path === `/api/projects/${project.id}/members`)
      return Response.json({ members: [], canManage: project.canManage });
    if (path === `/api/projects/${project.id}/pages`)
      return Response.json({ pages: [] });
    if (path === `/api/projects/${project.id}/boards`)
      return Response.json({ boards: [] });
    if (path === "/api/tasks") return Response.json({ tasks: [] });
    if (path === "/api/channels") return Response.json({ channels: choices });
    if (path === `/api/channels/${channel.id}/project`)
      return Response.json({
        channel: { ...channel, projectId: body?.projectId },
      });
    if (path === "/api/projects" && method === "POST")
      return Response.json({ project });
    if (path === `/api/projects/${project.id}`)
      return Response.json({ project });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  return { writes };
}

async function draw(page: () => ReactNode) {
  const root = createRootRoute({ component: Outlet });
  const projects = createRoute({
    getParentRoute: () => root,
    path: "/projects",
    component: page,
  });
  const one = createRoute({
    getParentRoute: () => root,
    path: "/projects/$projectId",
    component: () => null,
  });
  const channelRoute = createRoute({
    getParentRoute: () => root,
    path: "/channel/$channelId",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([projects, one, channelRoute]),
    history: createMemoryHistory({ initialEntries: ["/projects"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a project shows its agents, conversations, instructions and files", async () => {
  serve({ channels: [channel], files: [file] });
  const view = await draw(() => <ProjectPage project={detail} />);

  expect(await view.findByRole("heading", { name: "Website" })).toBeTruthy();
  expect(view.getByRole("tab", { name: /^Spaces/ })).toBeTruthy();
  expect(view.getByRole("tab", { name: /^Agents/ })).toBeTruthy();
  expect(view.getByRole("tab", { name: /^Files/ })).toBeTruthy();
  expect(view.getByRole("tab", { name: /^Instructions/ })).toBeTruthy();
  expect(await view.findByText("Landing page")).toBeTruthy();
  expect(await view.findByText("brief.pdf")).toBeTruthy();
  expect(view.getByText("Answer in Portuguese.")).toBeTruthy();
  expect(view.getByRole("button", { name: "Add" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Edit" })).toBeTruthy();
});

test("a read-only project has no management actions but can start a conversation", async () => {
  serve({ project: { ...detail, canManage: false } });
  const view = await draw(() => (
    <ProjectPage project={{ ...detail, canManage: false }} />
  ));

  expect(await view.findByRole("heading", { name: "Website" })).toBeTruthy();
  expect(view.queryByRole("button", { name: "Add agent" })).toBeNull();
  expect(view.queryByRole("button", { name: "Add" })).toBeNull();
  expect(view.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(
    view.getAllByRole("button", { name: "New space" }).length,
  ).toBeGreaterThan(0);
  expect(
    view.queryByRole("button", { name: "Remove from project" }),
  ).toBeNull();
});

test("a conversation can be moved into the project from its dialog", async () => {
  const writes = serve({ channels: [] }).writes;
  const view = await draw(() => <ProjectPage project={detail} />);
  const user = userEvent.setup({ document });

  await user.click(
    await view.findByRole("button", { name: "Add existing space" }),
  );
  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain("Landing page");
  await user.click(within(dialog).getByRole("button", { name: "Add" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      method: "PUT",
      path: "/api/channels/channel_1/project",
      body: { projectId: "project_1" },
    }),
  );
});

test("the create dialog submits a project and reports it", async () => {
  serve();
  const query = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const saved: ProjectDetail[] = [];
  const view = render(
    <QueryClientProvider client={query}>
      <ProjectDialog
        onOpenChange={() => {}}
        onSaved={(project) => saved.push(project as ProjectDetail)}
        open
      />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await user.type(await view.findByLabelText("Name"), "Website");
  await user.click(view.getByRole("button", { name: "Create project" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]?.name).toBe("Website");
});

test("the projects page shows the coming-soon state without a create button", async () => {
  const { writes } = serve();
  const view = await draw(() => <ProjectsSoonPage />);
  expect(await view.findByText("Projects are coming soon")).toBeTruthy();
  expect(view.queryByRole("button", { name: "New project" })).toBeNull();
  expect(writes.some((write) => write.path === "/api/projects")).toBe(false);
});

test("the missing and forbidden project pages say what happened", async () => {
  const missing = await draw(() => <ProjectUnavailablePage status={404} />);
  expect(
    await missing.findByRole("heading", { name: "Project not found" }),
  ).toBeTruthy();
  expect(
    missing.getByText("This project doesn't exist, or it was deleted."),
  ).toBeTruthy();
  cleanup();

  const forbidden = await draw(() => <ProjectUnavailablePage status={403} />);
  expect(
    await forbidden.findByText("You don't have access to this project."),
  ).toBeTruthy();
});
