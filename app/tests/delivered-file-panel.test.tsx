import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { FilePreview } from "@openbot/shared/delivered-file";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { DeliveredFileCard } from "@/components/files/delivered-file-card";
import {
  DeliveredFilePanel,
  DeliveredFileTitle,
} from "@/components/files/delivered-file-panel";
import i18n from "@/i18n";
import { FILE_FIXTURES } from "@/lib/files/fixtures";

/**
 * The card in the transcript, and the panel that opens it: one viewer per kind, and the three
 * boundaries the server's contract relies on.
 *
 * THE REAL FILES ARE THE FIXTURES. The panel asks `/api/channels/:channelId/files/:fileId/preview`,
 * so a test that stubbed a bare object would prove nothing about the switches; these go through the
 * same fetch, with the contract's own shapes, and assert what each kind draws.
 */

beforeAll(async () => {
  // The assertions are written in English; the product's default locale is pt-BR.
  await i18n.changeLanguage("en");
  GlobalRegistrator.register();
});
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
beforeEach(() => {
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      const match = /\/files\/([^/?]+)(\/preview)?$/.exec(url);
      const fileId = match?.[1] ?? "";
      const preview = FILE_FIXTURES[fileId];
      if (!preview) return new Response(null, { status: 404 });
      if (match?.[2]) {
        return Response.json(preview);
      }
      // The bytes: a tiny real PDF or PNG, so the browsers in the e2e can draw them too.
      return new Response("%PDF-1.4\n%%EOF", {
        headers: { "content-type": "application/octet-stream" },
      });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

function draw(node: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </I18nextProvider>,
  );
}

const file = (fileId: string) => {
  const preview = FILE_FIXTURES[fileId] as FilePreview;
  return {
    type: "file" as const,
    fileId,
    name: preview.name,
    size: preview.size,
    mimeType: preview.mimeType,
    kind: preview.kind,
  };
};

test("the card states the type, the name, the size and a download", async () => {
  const view = draw(
    <DeliveredFileCard channelId="canal-1" file={file("file-sheet")} />,
  );
  const card = await view.findByTestId("delivered-file-file-sheet");
  expect(card.textContent).toContain("cobrancas-outubro.xlsx");
  expect(card.textContent).toContain("Excel");
  expect(card.textContent).toContain("92.4 KB");
  const download = view.getByRole("button", { name: /Download/ });
  expect(download.getAttribute("href")).toBe(
    "/api/channels/canal-1/files/file-sheet",
  );
  expect(download.getAttribute("download")).toBe("cobrancas-outubro.xlsx");
});

test("pressing the name asks the caller to open the file", async () => {
  const opened: string[] = [];
  const view = draw(
    <DeliveredFileCard
      channelId="canal-1"
      file={file("file-md")}
      onOpen={() => opened.push("file-md")}
    />,
  );
  const card = await view.findByTestId("delivered-file-file-md");
  const button = card.querySelector("button");
  expect(button).not.toBeNull();
  button?.click();
  expect(opened).toEqual(["file-md"]);
});

/*
 * THE PDF IS THE ACCEPTANCE e2e'S, NOT THIS FILE'S. happy-dom navigates every iframe to its src and
 * has no `blob:` document to load, so mounting this viewer here throws inside the DOM library and
 * says nothing about the panel. `f1-delivered-files.test.ts` renders it in a real Chromium and
 * asserts the frame's own URL is the Blob, which is the fact that matters: the download route is
 * `application/octet-stream`, and pointing a frame at it would download rather than render.
 */

test("an HTML file runs in a sandbox with no scripts and no origin", async () => {
  const view = draw(
    <DeliveredFilePanel channelId="canal-1" fileId="file-html" />,
  );
  const frame = await view.findByTitle(/^Preview of pagina\.html$/);
  /*
   * THE SANDBOX IS THE BOUNDARY: an empty value means no scripts, no same-origin, no forms and no
   * popups. `allow-scripts` appearing here would be the whole protection gone.
   */
  expect(frame.getAttribute("sandbox")).toBe("");
  // The page's own source is carried as `srcdoc`, so nothing is loaded from this origin.
  expect(frame.getAttribute("srcdoc")).toContain("<h1>Página entregue</h1>");
  expect(frame.getAttribute("src")).toBeNull();
});

test("a Word file is drawn the same way, without scripts", async () => {
  const view = draw(
    <DeliveredFilePanel channelId="canal-1" fileId="file-doc" />,
  );
  const frame = await view.findByTitle(/^Preview of proposta-comercial\.docx$/);
  expect(frame.getAttribute("sandbox")).toBe("");
  expect(frame.getAttribute("srcdoc")).toContain("Proposta comercial");
});

test("a spreadsheet is a grid with the sheet's tabs and the row count", async () => {
  const view = draw(
    <DeliveredFilePanel channelId="canal-1" fileId="file-sheet" />,
  );
  await view.findByRole("table", { name: /Outubro/ });
  expect(view.getByText("Cliente 1")).toBeTruthy();
  // 341 data rows in the sheet (the header is not data), 11 in the preview: the panel says so.
  expect(view.getByText(/Showing 11 of 341 rows/)).toBeTruthy();
  expect(view.getByRole("tab", { name: "Setembro" })).toBeTruthy();
});

test("a CSV is one unnamed grid, with its own count", async () => {
  const view = draw(
    <DeliveredFilePanel channelId="canal-1" fileId="file-csv" />,
  );
  await view.findByRole("table", { name: /clientes/ });
  // 11 data rows, all of them shown: the header row is not counted as data. The exact
  // sentence, not a loose match: a future "111 rows" must not pass this.
  expect(view.getByText("11 rows")).toBeTruthy();
  expect(view.queryByRole("tab")).toBeNull();
});

test("markdown is drawn as a document, with its table and its links", async () => {
  const view = draw(
    <DeliveredFilePanel channelId="canal-1" fileId="file-md" />,
  );
  /*
   * The heading and the link are what this renderer draws in happy-dom; the table's cells are
   * Streamdown's own layout, which the e2e photographs instead. The two assertions here are the
   * ones that would break if the wrong renderer were used: a file opened as RAW TEXT would neither
   * have a heading nor a link.
   */
  expect(
    await view.findByRole("heading", { name: "Relatório de outubro" }),
  ).toBeTruthy();
  expect(view.getByRole("link", { name: "a planilha" })).toBeTruthy();
});

test("code is one numbered block, and says when it is only the first part", async () => {
  /*
   * THE HIGHLIGHTER IS ASYNC AND NEEDS A REAL BROWSER, so this asserts the text reached the block,
   * which is what the panel decides; the e2e photographs the highlighted result. The console line
   * Streamdown prints when Shiki cannot run in happy-dom is the environment's, not a failure.
   */
  const { unmount } = draw(
    <DeliveredFilePanel channelId="canal-1" fileId="file-code" />,
  );
  await waitFor(() =>
    expect(document.body.textContent).toContain("function total"),
  );
  unmount();

  const truncated = { ...FILE_FIXTURES["file-code"], truncated: true };
  global.fetch = Object.assign(async () => Response.json(truncated), {
    preconnect: originalFetch.preconnect,
  });
  const view = draw(
    <DeliveredFilePanel channelId="canal-1" fileId="file-code" />,
  );
  expect(
    await view.findByText(/This preview is the first part of the file/),
  ).toBeTruthy();
});

test("a zip is a card with a download, never a viewer", async () => {
  const view = draw(
    <>
      <DeliveredFileTitle channelId="canal-1" fileId="file-zip" />
      <DeliveredFilePanel channelId="canal-1" fileId="file-zip" />
    </>,
  );
  expect(
    await view.findByText(/There's no preview for this kind of file/),
  ).toBeTruthy();
  const download = view.getByRole("button", { name: /Download/ });
  expect(download.getAttribute("href")).toBe(
    "/api/channels/canal-1/files/file-zip",
  );
});

test("a file the server cannot show says so, with the download still offered", async () => {
  const view = draw(
    <>
      <DeliveredFileTitle channelId="canal-1" fileId="inexistente" />
      <DeliveredFilePanel channelId="canal-1" fileId="inexistente" />
    </>,
  );
  expect(
    await view.findByText(/That file is no longer available/),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: /Download/ })).toBeTruthy();
});

/*
 * OS CASOS EXTREMOS DO #693: muitos arquivos abertos e um arquivo que falha ou está vazio. O
 * painel tem de manter o ativo à vista, guardar o resto atrás de "+N" e oferecer as duas saídas
 * (tentar de novo e baixar) sem mudar o cabeçalho.
 */
test("many open files keep the active one on screen and the rest behind +N", async () => {
  const open = [
    file("file-md"),
    file("file-code"),
    file("file-sheet"),
    file("file-zip"),
    file("file-html"),
  ];
  const closed: string[] = [];
  const view = draw(
    <DeliveredFilePanel
      channelId="canal-1"
      fileId="file-code"
      onCloseFile={(id) => closed.push(id)}
      openFiles={open}
    />,
  );
  const chips = view.container.querySelector(
    "[data-slot=delivered-file-chips]",
  );
  expect(chips?.textContent).toContain("totais.ts");
  // The active file is drawn even though it is not the first in the caller's list.
  expect(chips?.textContent).toContain("resumo.md");
  const more = view.getByRole("button", { name: "More files" });
  expect(more.textContent).toBe("+3");
  more.click();
  expect(
    await view.findByRole("menuitem", { name: /cobrancas-outubro\.xlsx/ }),
  ).toBeTruthy();
  view.getByRole("button", { name: "Close totais.ts" }).click();
  expect(closed).toEqual(["file-code"]);
});

test("a file that cannot open says so, and offers try again and download", async () => {
  let calls = 0;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      if (String(input).endsWith("/preview")) {
        calls += 1;
        return new Response(null, { status: 500 });
      }
      return new Response("", { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = draw(
    <DeliveredFilePanel
      channelId="canal-1"
      fileId="file-md"
      known={file("file-md")}
    />,
  );
  expect(await view.findByText("Couldn't open this file.")).toBeTruthy();
  const retry = view.getByRole("button", { name: /Try again/ });
  expect(retry).toBeTruthy();
  expect(view.getByRole("button", { name: /Download/ })).toBeTruthy();
  const before = calls;
  retry.click();
  await waitFor(() => expect(calls).toBeGreaterThan(before));
});

test("an empty markdown says there is nothing readable, with the header intact", async () => {
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      if (String(input).endsWith("/preview"))
        return Response.json({ ...FILE_FIXTURES["file-md"], text: "" });
      return new Response("", { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = draw(
    <DeliveredFilePanel channelId="canal-1" fileId="file-md" />,
  );
  expect(
    await view.findByText("This document has no readable content."),
  ).toBeTruthy();
  expect(view.getAllByText("resumo.md").length).toBeGreaterThan(0);
});
