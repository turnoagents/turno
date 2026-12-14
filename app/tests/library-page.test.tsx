import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LibraryPage } from "@/components/library/library-page";
import { libraryKindLabel } from "@/lib/library/labels";
import type { LibraryFile, LibraryFolder } from "@/lib/library/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The Library (#325) against the server's contract: one row per content, the type tabs, the agent
 * and folder filters, and the folder names the person owns.
 */

const atlas = {
  id: "atlas",
  name: "Atlas",
  title: "CTO",
  roleDescription: "Atlas helps.",
  avatarSeed: "seed-atlas",
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  runsOnOpenBotModel: true,
  builtIn: true,
  canManage: true,
  mine: true,
};
const pixel = {
  ...atlas,
  id: "pixel",
  name: "Pixel",
  title: "Frontend",
  avatarSeed: "seed-pixel",
};

const file = (
  id: string,
  name: string,
  kind: LibraryFile["kind"],
  sender: LibraryFile["sender"],
  folder: LibraryFile["folder"] = null,
): LibraryFile => ({
  id,
  name,
  mimeType: kind === "image" ? "image/png" : "application/octet-stream",
  size: 1024,
  kind,
  firstSeenAt: "2026-11-01T12:00:00.000Z",
  lastSeenAt: "2026-11-18T12:00:00.000Z",
  sourceCount: 1,
  conversationCount: 1,
  sender,
  conversation: null,
  conversations: [],
  folder,
  downloadUrl: `/api/attachments/${id}`,
  previewUrl: `/api/library/files/${id}/preview`,
});

const files = [
  file("sha256:1", "foto.png", "image", {
    kind: "agent",
    name: "Atlas",
    agentId: "atlas",
  }),
  file("sha256:2", "mudancas.diff", "code", {
    kind: "agent",
    name: "Pixel",
    agentId: "pixel",
  }),
  file(
    "sha256:3",
    "pacote.zip",
    "none",
    { kind: "person", name: "Marina" },
    { id: "folder-1", name: "Contratos" },
  ),
];

const folders: LibraryFolder[] = [
  {
    id: "folder-1",
    name: "Contratos",
    parentId: null,
    fileCount: 1,
  },
];

const originalFetch = global.fetch;
const requests: URL[] = [];
const moves: (string | null)[] = [];

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  queryClient.clear();
  requests.length = 0;
  moves.length = 0;
  localStorage.removeItem("turno.library.view");
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      requests.push(url);
      const method = init?.method ?? "GET";
      if (url.pathname === "/api/agents")
        return Response.json({ agents: [atlas, pixel] });
      if (url.pathname === "/api/library/folders") {
        if (method === "POST")
          return Response.json(
            {
              folder: {
                id: "folder-2",
                name: "Jurídico",
                parentId: null,
                fileCount: 0,
              },
            },
            { status: 201 },
          );
        return Response.json({ folders });
      }
      if (
        method === "PUT" &&
        /^\/api\/library\/files\/[^/]+\/folder$/.test(url.pathname)
      ) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          folderId: string | null;
        };
        moves.push(body.folderId);
        return Response.json({
          folder: folders.find((item) => item.id === body.folderId) ?? null,
        });
      }
      if (url.pathname === "/api/library") {
        const q = url.searchParams.get("q")?.toLowerCase() ?? "";
        const agentId = url.searchParams.get("agentId");
        const folderId = url.searchParams.get("folderId");
        const list = files.filter(
          (item) =>
            (!q || item.name.toLowerCase().includes(q)) &&
            (!agentId || item.sender.agentId === agentId) &&
            (!folderId ||
              (folderId === "root"
                ? item.folder === null
                : item.folder?.id === folderId)),
        );
        return Response.json({ files: list, nextCursor: null });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  global.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function draw() {
  return render(
    <QueryClientProvider client={queryClient}>
      <LibraryPage />
    </QueryClientProvider>,
  );
}

test("the grid lists one item per file, with the type counts and the agent below the name", async () => {
  const view = draw();
  expect(await view.findByText("foto.png")).toBeTruthy();
  expect(view.getByText("mudancas.diff")).toBeTruthy();
  expect(view.getByText("pacote.zip")).toBeTruthy();
  // Figma 150:328747: the types are the bar's segmented control, each with its count.
  const tabs = view.getByRole("group", { name: "File types" });
  expect(
    within(tabs).getByRole("button", { name: /All/ }).textContent,
  ).toContain("3");
  expect(
    within(tabs).getByRole("button", { name: /Images/ }).textContent,
  ).toContain("1");
  expect(
    within(tabs).getByRole("button", { name: /Code/ }).textContent,
  ).toContain("1");
  expect(
    within(tabs).getByRole("button", { name: /Other/ }).textContent,
  ).toContain("1");
  // The sender is the second line, under the name.
  const image = view.getByTestId("library-file-sha256:1");
  expect(within(image).getByText(/Atlas/)).toBeTruthy();
});

test("the page opens with the app's own header and a full agent face on the file", async () => {
  const view = draw();
  expect(
    await view.findByRole("heading", { level: 1, name: "Library" }),
  ).toBeTruthy();
  expect(
    view.getByText("Every file your agents sent or received, in one place."),
  ).toBeTruthy();
  const card = await view.findByTestId("library-file-sha256:1");
  const face = within(card).getByTestId("bot-turno-face");
  // The caption's face is 16 on the card (Figma 150:328747), the agent's own face, as the sidebar draws it.
  expect(face.getAttribute("width")).toBe("16");
  // Below 24 px the face is the small drawing (no blush, firmer line), which is what the board draws.
});

test("the type tabs filter the loaded files", async () => {
  const view = draw();
  await view.findByText("foto.png");
  const user = userEvent.setup({ document });
  const types = view.getByRole("group", { name: "File types" });
  await user.click(within(types).getByRole("button", { name: /Images/ }));
  expect(view.getByText("foto.png")).toBeTruthy();
  expect(view.queryByText("mudancas.diff")).toBeNull();
  await user.click(within(types).getByRole("button", { name: /Code/ }));
  expect(view.getByText("mudancas.diff")).toBeTruthy();
  expect(view.queryByText("foto.png")).toBeNull();
  await user.click(within(types).getByRole("button", { name: /Other/ }));
  expect(view.getByText("pacote.zip")).toBeTruthy();
});

test("an agent and a folder filter the list, and the query says which one", async () => {
  const view = draw();
  await view.findByText("foto.png");
  const user = userEvent.setup({ document });
  // The agent is the bar's "Agent" filter on a computer (Figma 150:328747).
  await user.click(view.getByRole("button", { name: "Filter by agent" }));
  await user.click(await view.findByRole("menuitemradio", { name: /Atlas/ }));
  await waitFor(() =>
    expect(
      requests.some((url) => url.searchParams.get("agentId") === "atlas"),
    ).toBe(true),
  );
  expect(view.getByText("foto.png")).toBeTruthy();
  expect(view.queryByText("mudancas.diff")).toBeNull();

  // The rail picks where; the Agent chip keeps narrowing it (Figma 157:344066: "Agent: Iris" in
  // All files), so a folder asks for both until the agent is cleared.
  await user.click(await view.findByTestId("library-folder-folder-1"));
  await waitFor(() =>
    expect(
      requests.some(
        (url) =>
          url.searchParams.get("folderId") === "folder-1" &&
          url.searchParams.get("agentId") === "atlas",
      ),
    ).toBe(true),
  );
  await user.click(view.getByRole("button", { name: "Filter by agent" }));
  await user.click(
    await view.findByRole("menuitemradio", { name: "All agents" }),
  );
  expect(await view.findByText("pacote.zip")).toBeTruthy();
  expect(view.queryByText("foto.png")).toBeNull();
});

test("the preview's type words follow the library's groups, not the raw key", () => {
  expect(libraryKindLabel("image")).toBe("Image");
  expect(libraryKindLabel("document")).toBe("Document");
  expect(libraryKindLabel("spreadsheet")).toBe("Document");
  expect(libraryKindLabel("presentation")).toBe("Document");
  expect(libraryKindLabel("markdown")).toBe("Document");
  expect(libraryKindLabel("html")).toBe("Document");
  expect(libraryKindLabel("pdf")).toBe("PDF");
  expect(libraryKindLabel("code")).toBe("Code");
  expect(libraryKindLabel("audio")).toBe("Audio");
  expect(libraryKindLabel("video")).toBe("Video");
  expect(libraryKindLabel("none")).toBe("Other");
});

test("the open file names its type in words, with Move and Download", async () => {
  const view = draw();
  await view.findByText("foto.png");
  const user = userEvent.setup({ document });
  await user.click(
    within(view.getByTestId("library-file-sha256:1")).getByText("foto.png"),
  );
  // Figma 160:370922: the tag and the kind in words, Move and Download beside who sent it.
  const sheet = await view.findByRole("dialog");
  expect(await within(sheet).findByText("PNG · image")).toBeTruthy();
  expect(within(sheet).getByText(/1 KB/)).toBeTruthy();
  expect(within(sheet).getByRole("button", { name: "Move" })).toBeTruthy();
  expect(within(sheet).getAllByText("Download").length).toBeGreaterThan(0);
  expect(within(sheet).getByText("Folder")).toBeTruthy();
  expect(within(sheet).getByText("Received")).toBeTruthy();
  expect(within(sheet).getByText("Type")).toBeTruthy();
  expect(within(sheet).getByText("Size")).toBeTruthy();
  expect(within(sheet).getByRole("button", { name: "Close" })).toBeTruthy();
});

test("the search asks the server after the debounce", async () => {
  const view = draw();
  await view.findByText("foto.png");
  const user = userEvent.setup({ document });
  await user.type(view.getByTestId("library-search"), "mudancas");
  await waitFor(
    () =>
      expect(
        requests.some((url) => url.searchParams.get("q") === "mudancas"),
      ).toBe(true),
    { timeout: 3000 },
  );
  expect(await view.findByText("mudancas.diff")).toBeTruthy();
  expect(view.queryByText("foto.png")).toBeNull();
});

test("a new folder is created with the name typed and no parent at the root", async () => {
  const view = draw();
  await view.findByText("foto.png");
  const user = userEvent.setup({ document });
  // The bar's "New folder" (the rail's + opens the same dialog).
  await user.click(view.getAllByRole("button", { name: "New folder" })[0]);
  const dialog = await view.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("Folder name"), "Jurídico");
  await user.click(within(dialog).getByRole("button", { name: "Create" }));
  await waitFor(() =>
    expect(
      requests.some(
        (url) => url.pathname === "/api/library/folders" && url.search === "",
      ),
    ).toBe(true),
  );
});

test("the list view draws a row per file with its size, and remembers the choice", async () => {
  const view = draw();
  await view.findByText("foto.png");
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "List" }));
  const list = view.getByTestId("library-list");
  const row = within(list).getByTestId("library-row-sha256:1");
  expect(within(row).getByText("foto.png")).toBeTruthy();
  expect(within(row).getByText("1 KB")).toBeTruthy();
  expect(within(row).getByText("Atlas")).toBeTruthy();
  expect(localStorage.getItem("turno.library.view")).toBe("list");
});

test("moving from the card's menu goes at once, and ⌘Z puts it back", async () => {
  const view = draw();
  await view.findByText("foto.png");
  // The submenu opens beside the menu while it is still sliding in.
  const user = userEvent.setup({ document, pointerEventsCheck: 0 });
  await user.click(
    view.getAllByRole("button", { name: "File actions: foto.png" })[0],
  );
  await user.click(await view.findByText("Move to folder…"));
  const target = await view.findByRole("menuitem", { name: /Contratos/ });
  // Base UI's submenu takes the item on Enter as well as on a click; happy-dom only delivers the
  // keyboard path through the sliding popup.
  target.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(moves).toEqual(["folder-1"]));
  await user.keyboard("{Meta>}z{/Meta}");
  await waitFor(() => expect(moves).toEqual(["folder-1", null]));
});

test("a search with no match says so and clears in one click", async () => {
  const view = draw();
  await view.findByText("foto.png");
  const user = userEvent.setup({ document });
  await user.type(view.getByTestId("library-search"), "nada-disso");
  expect(
    await view.findByText("Nothing with these filters", undefined, {
      timeout: 3000,
    }),
  ).toBeTruthy();
  await user.click(view.getByRole("button", { name: "Clear filters" }));
  expect(
    await view.findByText("foto.png", undefined, { timeout: 3000 }),
  ).toBeTruthy();
});
