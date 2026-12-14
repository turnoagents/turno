import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ConversationFiles } from "@/components/computer/conversation-files";
import { PanelBody } from "@/components/channels/conversation-panel";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The Files tab of a conversation (#228): what its people sent and what its Bot delivered, with who
 * sent each one — never the agent's workspace, which is what the tab used to show.
 *
 * The list comes from one server read (`GET /api/channels/:id/files`); this test holds the panel to
 * that contract, including the empty conversation, and fails on the base, where the tab renders the
 * workspace browser and asks `/api/computers/:id/files/list` instead.
 */

const originalFetch = globalThis.fetch;
let calls: string[] = [];

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("pt-BR");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  calls = [];
});
afterAll(async () => {
  await settleReactWork();
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

function serve(files: unknown[], options: { truncated?: boolean } = {}) {
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const request =
        input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(request.url, "http://localhost");
      calls.push(url.pathname);
      if (url.pathname === "/api/capabilities")
        return Response.json({ botComputers: true });
      if (url.pathname === "/api/channels/canal-1/files")
        return Response.json({
          files,
          truncated: options.truncated === true,
        });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

const personFile = {
  id: "file-person-1",
  name: "briefing.pdf",
  size: 248_120,
  mimeType: "application/pdf",
  kind: "pdf",
  sentAt: "2026-11-16T18:10:00.000Z",
  sender: { kind: "person", name: "Ana" },
};

const agentFile = {
  id: "file-agent-1",
  name: "relatorio.md",
  size: 1_820,
  mimeType: "text/markdown",
  kind: "markdown",
  sentAt: "2026-11-16T19:40:00.000Z",
  sender: { kind: "agent", name: "Dev-Pixel" },
};

test("the tab lists what the person sent and what the agent delivered, naming both", async () => {
  serve([agentFile, personFile]);
  const opened: string[] = [];
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ConversationFiles
        agentId="dev-pixel"
        channelId="canal-1"
        onOpen={(file) => opened.push(file.id)}
      />
    </QueryClientProvider>,
  );

  expect(await view.findByText("briefing.pdf")).toBeTruthy();
  expect(view.getByText("relatorio.md")).toBeTruthy();
  expect(view.getByText("Enviado por Ana")).toBeTruthy();
  expect(view.getByText("Entregue por Dev-Pixel")).toBeTruthy();
  expect(view.getByText(/PDF · 248,1 KB/)).toBeTruthy();
  expect(view.getByText(/Markdown · 1,8 KB/)).toBeTruthy();
  expect(view.getByLabelText("Baixar briefing.pdf").getAttribute("href")).toBe(
    "/api/channels/canal-1/files/file-person-1",
  );

  fireEvent.click(view.getByText("relatorio.md"));
  expect(opened).toEqual(["file-agent-1"]);

  // The workspace browser is one press away and is not what the tab opens on.
  expect(calls).not.toContain("/api/computers/dev-pixel/files/list");
  expect(calls).toContain("/api/channels/canal-1/files");
});

test("an empty conversation says so instead of showing an empty disk", async () => {
  serve([]);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ConversationFiles channelId="canal-1" />
    </QueryClientProvider>,
  );
  expect(
    await view.findByText("Esta conversa ainda não tem arquivos."),
  ).toBeTruthy();
  expect(
    view.getByText("Anexe um arquivo ou peça ao agente para entregar um."),
  ).toBeTruthy();
});

test("a capped list says it is capped", async () => {
  serve([personFile], { truncated: true });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ConversationFiles channelId="canal-1" />
    </QueryClientProvider>,
  );
  expect(
    await view.findByText("Só os arquivos mais recentes aparecem."),
  ).toBeTruthy();
});

test("the conversation's Files tab is the conversation's list, not the workspace", async () => {
  serve([personFile]);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <PanelBody
        agentId="dev-pixel"
        channelId="canal-1"
        name="Dev-Pixel"
        tab="files"
        threadId="thread-1"
      />
    </QueryClientProvider>,
  );
  expect(await view.findByText("Arquivos desta conversa")).toBeTruthy();
  expect(await view.findByText("briefing.pdf")).toBeTruthy();
  expect(calls).not.toContain("/api/computers/dev-pixel/files/list");
  expect(calls).not.toContain("/api/computers/dev-pixel/files/read");
});
