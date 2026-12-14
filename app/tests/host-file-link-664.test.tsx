import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { WorkGroup } from "@/components/channels/tool-activity";
import { WorkBlock } from "@/components/channels/work-block";
import { HostFilePreview } from "@/components/files/host-file-preview";
import i18n from "@/i18n";
import { hostAccessKeys } from "@/lib/computers/host-access";
import type { HostFileTarget } from "@/lib/files/host-file";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

type ToolItem = Extract<WorkGroup["entries"][number], { kind: "tool" }>;

function call(
  id: string,
  name: string,
  args: Record<string, unknown>,
  result = "ok",
): ToolItem {
  return {
    kind: "tool",
    id,
    toolCall: {
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
    result,
  };
}

function group(...entries: WorkGroup["entries"]): WorkGroup {
  return {
    kind: "work",
    id: "work:test",
    startedAt: "2026-12-02T10:00:00.000Z",
    entries,
  };
}

function queryWithGrants(grants: unknown[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(hostAccessKeys.status(), {
    connected: true,
    desktop: true,
    grants,
    pending: [],
  });
  return client;
}

/** The work block draws its steps only once opened (#3258 lazy body); open every collapsed one. */
function openWorkBlocks(view: ReturnType<typeof render>) {
  for (const toggle of view.container.querySelectorAll(
    'button[aria-expanded="false"]',
  ))
    fireEvent.click(toggle);
  return view;
}

function draw(
  client: QueryClient,
  block: WorkGroup,
  onOpenHostFile?: (file: HostFileTarget) => void,
) {
  return openWorkBlocks(
    render(
      <QueryClientProvider client={client}>
        <WorkBlock
          active={false}
          agentId="bot-a"
          endedAt="2026-12-02T10:04:00.000Z"
          group={block}
          onOpenHostFile={onOpenHostFile}
        />
      </QueryClientProvider>,
    ),
  );
}

const grant = {
  id: "grant-a",
  botId: "bot-a",
  actorId: "user-a",
  displayName: "site",
  root: "/Users/ana/site",
};

test("a read inside the grant is a focusable link that opens the preview at its range", () => {
  let opened: HostFileTarget | undefined;
  const client = queryWithGrants([grant]);
  const view = draw(
    client,
    group(
      call("read", "host_read_file", {
        path: "src/app.ts",
        grantId: "grant-a",
        startLine: 2,
        lineCount: 3,
      }),
    ),
    (file) => {
      opened = file;
    },
  );
  const link = view.getByRole("link", { name: /Open file: src\/app\.ts/ });
  // A native button keeps Enter/Space and the tab order; role=link is what the screen reader says.
  expect(link.tagName).toBe("BUTTON");
  expect(link.tabIndex).toBe(0);
  fireEvent.click(link);
  expect(opened).toMatchObject({
    botId: "bot-a",
    grantId: "grant-a",
    path: "src/app.ts",
    relativePath: "src/app.ts",
    mode: "read",
    startLine: 2,
    lineCount: 3,
  });
});

test("an absolute path under the grant is linked; one outside is plain text with the reason", () => {
  const client = queryWithGrants([grant]);
  const inside = draw(
    client,
    group(
      call("read", "host_read_file", {
        path: "/Users/ana/site/src/app.ts",
      }),
    ),
    () => {},
  );
  expect(
    inside.getByRole("link", {
      name: /Open file: \/Users\/ana\/site\/src\/app\.ts/,
    }),
  ).toBeTruthy();
  cleanup();

  const outside = draw(
    client,
    group(
      call("read", "host_read_file", {
        path: "/Users/ana/other/secret.ts",
      }),
    ),
    () => {},
  );
  const text = outside.getByText(/secret\.ts/);
  expect(text.closest('[role="link"]')).toBeNull();
  expect(text.getAttribute("title")).toContain("Outside the folder");
});

test("a revoked grant, a group without an agent and a non-host tool do not become links", () => {
  const revoked = queryWithGrants([{ ...grant, revoked: true }]);
  const view = draw(
    revoked,
    group(call("read", "host_read_file", { path: "src/app.ts" })),
    () => {},
  );
  expect(view.queryByRole("link", { name: /Open file/ })).toBeNull();
  cleanup();

  const noAgent = render(
    <QueryClientProvider client={queryWithGrants([grant])}>
      <WorkBlock
        active={false}
        endedAt="2026-12-02T10:04:00.000Z"
        group={group(call("read", "host_read_file", { path: "src/app.ts" }))}
        onOpenHostFile={() => {}}
      />
    </QueryClientProvider>,
  );
  expect(noAgent.queryByRole("link", { name: /Open file/ })).toBeNull();
  cleanup();

  const coding = draw(
    queryWithGrants([grant]),
    group(call("read", "Read", { file_path: "src/app.ts" })),
    () => {},
  );
  expect(coding.queryByRole("link", { name: /Open file/ })).toBeNull();
});

test("the Mac menu on the link offers the two desktop actions", async () => {
  const shell = window as unknown as {
    __TAURI_INTERNALS__?: {
      transformCallback: () => number;
      invoke: () => Promise<unknown>;
    };
  };
  shell.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async () => undefined,
  };
  try {
    const client = queryWithGrants([grant]);
    const view = draw(
      client,
      group(call("read", "host_read_file", { path: "src/app.ts" })),
      () => {},
    );
    fireEvent.contextMenu(view.getByRole("link", { name: /Open file/ }));
    expect(await view.findByText("Open in default app")).toBeTruthy();
    expect(view.getByText("Show in Finder")).toBeTruthy();
  } finally {
    delete shell.__TAURI_INTERNALS__;
  }
});

test("a path that climbs out with .. does not become a link", () => {
  const client = queryWithGrants([grant]);
  const relative = draw(
    client,
    group(call("read", "host_read_file", { path: "../../etc/passwd" })),
    () => {},
  );
  expect(relative.queryByRole("link", { name: /Open file/ })).toBeNull();
  cleanup();

  const absolute = draw(
    client,
    group(
      call("read", "host_read_file", {
        path: "/Users/ana/site/../../etc/passwd",
      }),
    ),
    () => {},
  );
  expect(absolute.queryByRole("link", { name: /Open file/ })).toBeNull();
});

test("an edit carries the diff texts and a write carries the content", () => {
  const edits: HostFileTarget[] = [];
  const client = queryWithGrants([grant]);
  const editView = draw(
    client,
    group(
      call("edit", "host_edit_file", {
        path: "channel-history.ts",
        oldText: "a\nb",
        newText: "a\nb\nc",
      }),
    ),
    (file) => edits.push(file),
  );
  // The appended line is the only change; the whole file is not.
  expect(editView.getByText("+1")).toBeTruthy();
  expect(editView.queryByText("−2")).toBeNull();
  fireEvent.click(
    editView.getByRole("link", { name: /Open file: channel-history\.ts/ }),
  );
  expect(edits[0]).toMatchObject({
    mode: "edit",
    oldText: "a\nb",
    newText: "a\nb\nc",
  });
  cleanup();

  const writes: HostFileTarget[] = [];
  const writeView = draw(
    client,
    group(
      call("write", "host_write_file", {
        path: "share-file.test.tsx",
        content: "1\n2\n3",
      }),
    ),
    (file) => writes.push(file),
  );
  fireEvent.click(
    writeView.getByRole("link", { name: /Open file: share-file\.test\.tsx/ }),
  );
  expect(writes[0]).toMatchObject({
    mode: "write",
    content: "1\n2\n3",
  });
});

test("the preview shows the read range, and a missing file says so without throwing", async () => {
  await i18n.changeLanguage("en");
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      Response.json({
        status: "ok",
        text: "one\ntwo\nthree",
        startLine: 2,
        endLine: 2,
        totalLines: 3,
        relativePath: "src/app.ts",
      })) as unknown as typeof fetch;
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <HostFilePreview
          file={{
            botId: "bot-a",
            grantId: "grant-a",
            path: "src/app.ts",
            relativePath: "src/app.ts",
            mode: "read",
            startLine: 2,
            lineCount: 1,
          }}
        />
      </QueryClientProvider>,
    );
    await view.findByText("two");
    expect(view.getByText("Read-only", { exact: false })).toBeTruthy();
    cleanup();

    globalThis.fetch = (async () =>
      Response.json(
        { status: "not_found" },
        { status: 404 },
      )) as unknown as typeof fetch;
    const missing = render(
      <QueryClientProvider client={new QueryClient()}>
        <HostFilePreview
          file={{
            botId: "bot-a",
            grantId: "grant-a",
            path: "gone.ts",
            mode: "read",
          }}
        />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(missing.getByText("File not found")).toBeTruthy(),
    );
    expect(
      missing.getByText("This file is no longer in that folder."),
    ).toBeTruthy();
  } finally {
    globalThis.fetch = original;
  }
});

test("a read without a range goes through the shared file preview body", async () => {
  await i18n.changeLanguage("en");
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      Response.json({
        status: "ok",
        text: "one\ntwo",
        relativePath: "src/app.ts",
        totalLines: 2,
      })) as unknown as typeof fetch;
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <HostFilePreview
          file={{
            botId: "bot-a",
            grantId: "grant-a",
            path: "src/app.ts",
            relativePath: "src/app.ts",
            mode: "read",
          }}
        />
      </QueryClientProvider>,
    );
    expect(await view.findByText("one")).toBeTruthy();
    expect(view.getByText("two")).toBeTruthy();
  } finally {
    globalThis.fetch = original;
  }
});

test("a file that is gone still shows the recorded diff", async () => {
  await i18n.changeLanguage("en");
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      Response.json(
        { status: "not_found" },
        { status: 404 },
      )) as unknown as typeof fetch;
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <HostFilePreview
          file={{
            botId: "bot-a",
            grantId: "grant-a",
            path: "channel-history.ts",
            mode: "edit",
            oldText: "a\nb",
            newText: "a\nb\nc",
          }}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(view.getByText("File not found")).toBeTruthy());
    expect(view.getByText("+1")).toBeTruthy();
    expect(view.getByText("+c")).toBeTruthy();
    expect(view.queryByText("+b")).toBeNull();
    expect(view.queryByText("−b")).toBeNull();
  } finally {
    globalThis.fetch = original;
  }
});
