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
import { LibraryPage } from "@/components/library/library-page";
import type { LibraryFile } from "@/lib/library/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Sentinel #837 — direct destinations from the global search.
 *
 * The attack: a person is already in the Library with one search in the box, opens Cmd+K and
 * clicks a file from another conversation. The app navigates to `/library?file=<id>&q=<name>`.
 * The route hands the new values to `LibraryPage` as props, but the page keeps its own state.
 */

const file = (id: string, name: string): LibraryFile => ({
  id,
  name,
  mimeType: "application/pdf",
  size: 1024,
  kind: "pdf",
  firstSeenAt: "2026-11-01T12:00:00.000Z",
  lastSeenAt: "2026-11-18T12:00:00.000Z",
  sourceCount: 1,
  conversationCount: 1,
  sender: { kind: "person", name: "Marina" },
  conversation: null,
  conversations: [],
  folder: null,
  downloadUrl: `/api/attachments/${id}`,
  previewUrl: `/api/library/files/${id}/preview`,
});

const foto = file("sha256:1", "foto.png");
const diff = file("sha256:2", "mudancas.diff");
const files = [foto, diff];

const originalFetch = global.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  queryClient.clear();
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      void init;
      if (url.pathname === "/api/agents") return Response.json({ agents: [] });
      if (url.pathname === "/api/library/folders")
        return Response.json({ folders: [] });
      if (url.pathname === "/api/library") {
        const q = url.searchParams.get("q")?.toLowerCase() ?? "";
        return Response.json({
          files: files.filter(
            (item) => !q || item.name.toLowerCase().includes(q),
          ),
          nextCursor: null,
        });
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

const page = (props: { initialFileId?: string; initialQuery?: string }) => (
  <QueryClientProvider client={queryClient}>
    <LibraryPage {...props} />
  </QueryClientProvider>
);

test("a fresh mount with ?file= and ?q= opens the file", async () => {
  const view = render(
    page({ initialFileId: diff.id, initialQuery: diff.name }),
  );
  const sheet = await view.findByRole("dialog");
  expect(within(sheet).getAllByText("mudancas.diff").length).toBeGreaterThan(0);
});

test("[ACHADO] a file hit opens when the Library was already filtered", async () => {
  const view = render(page({ initialQuery: foto.name }));
  await view.findByText("foto.png");
  expect(view.queryByText("mudancas.diff")).toBeNull();

  // What the router does when the search result is clicked while /library is mounted.
  view.rerender(page({ initialFileId: diff.id, initialQuery: diff.name }));

  // Desired: the page takes the address as the new filter and opens the file it names.
  await waitFor(
    () =>
      expect(
        (view.getByTestId("library-search") as HTMLInputElement).value,
      ).toBe("mudancas.diff"),
    { timeout: 1500 },
  );
  expect(await view.findByRole("dialog")).toBeTruthy();
});
