import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Streamdown } from "streamdown";
import { KnowledgeCitationProvider } from "@/components/knowledge/citation";
import i18n from "@/i18n";
import type { KnowledgeCitation } from "@/lib/knowledge/types";
import { markdownComponents, replyRemarkPlugins } from "@/lib/markdown";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * `[n]` in a Bot's answer: the number is a button, the source opens beside the conversation on a
 * wide window and from the bottom on a narrow one, Escape closes it, and focus goes back to the
 * number. The answer stays readable when the tool result has no citation at all.
 */

const originalFetch = globalThis.fetch;
let originalMatchMedia: typeof window.matchMedia;
let wide = true;

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalMatchMedia = window.matchMedia;
  await i18n.changeLanguage("pt-BR");
});

afterAll(async () => {
  await settleReactWork();
  await i18n.changeLanguage("en");
  globalThis.fetch = originalFetch;
  window.matchMedia = originalMatchMedia;
  GlobalRegistrator.unregister();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  window.matchMedia = originalMatchMedia;
});

const documentRow = {
  id: "d1",
  baseId: "b1",
  sourceType: "google_drive",
  sourceUrl: "https://drive.google.com/file/d/abc/view",
  title: "Política de férias 2026",
  mimeType: "application/pdf",
  sizeBytes: 1_200_000,
  pageCount: 20,
  status: "ready",
  errorCode: null,
  errorMessage: null,
  createdAt: "2026-11-08T10:00:00.000Z",
  updatedAt: "2026-11-08T10:00:00.000Z",
};

const baseRow = {
  id: "b1",
  name: "Política de férias",
  description: "",
  scope: "person",
  role: "owner",
  documents: 24,
  ready: 24,
  failed: 0,
  bytes: 6_200_000,
  embedding: {
    provider: "openai-api",
    model: "text-embedding-3-small",
    dimensions: 1024,
    status: "ready",
    error: null,
  },
  createdAt: "2026-11-08T10:00:00.000Z",
  updatedAt: "2026-11-08T10:00:00.000Z",
};

const citations = new Map<number, KnowledgeCitation>([
  [
    1,
    {
      n: 1,
      documentId: "d1",
      title: "Política de férias 2026",
      locator: { page: 12 },
      snippet:
        "O colaborador tem direito a 30 dias corridos de férias por ano.",
      url: "https://drive.google.com/file/d/abc/view",
      score: 1,
      query: "quantos dias de férias",
    },
  ],
  [
    2,
    {
      n: 2,
      documentId: "d1",
      title: "Política de férias 2026",
      locator: { page: 13 },
      snippet: "O pedido precisa chegar ao gestor com 30 dias de antecedência.",
      url: null,
      score: 1,
      query: "quantos dias de férias",
    },
  ],
]);

function serve() {
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      if (url.pathname === "/api/knowledge/documents/d1") {
        return Response.json({ document: documentRow, chunks: 2 });
      }
      if (url.pathname === "/api/knowledge/bases") {
        return Response.json({ bases: [baseRow] });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

/** Only the citation band depends on the width; the rest of the window stays out of this test. */
function setWide(matches: boolean) {
  wide = matches;
  window.matchMedia = ((query: string) => ({
    matches: wide && query.includes("min-width:1024px"),
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

const ANSWER =
  "Você tem direito a **30 dias corridos** de férias por ano[1]. O pedido precisa chegar com 30 dias de antecedência[2].";

function draw() {
  return render(
    <QueryClientProvider client={queryClient}>
      <KnowledgeCitationProvider citations={citations}>
        <Streamdown
          components={markdownComponents}
          remarkPlugins={replyRemarkPlugins}
        >
          {ANSWER}
        </Streamdown>
      </KnowledgeCitationProvider>
    </QueryClientProvider>,
  );
}

test("a citation number opens its source beside the conversation on a wide window", async () => {
  setWide(true);
  serve();
  const view = draw();

  const first = await view.findByRole("button", {
    name: "Fonte 1: Política de férias 2026, página 12",
  });
  fireEvent.click(first);

  const sheet = await waitFor(() => {
    const element = document.querySelector<HTMLElement>(
      '[data-slot="sheet-content"]',
    );
    expect(element).not.toBeNull();
    return element as HTMLElement;
  });
  expect(sheet.getAttribute("data-side")).toBe("right");
  expect(document.querySelector('[data-slot="sheet-overlay"]')).toBeNull();
  expect(sheet.textContent).toContain("Fonte 1 de 2");
  expect(sheet.textContent).toContain(
    "O colaborador tem direito a 30 dias corridos de férias por ano.",
  );
  expect(sheet.textContent).toContain("PDF · página 12 · Política de férias");
});

test("on a narrow window the source comes from the bottom and Escape closes it, focus going back", async () => {
  setWide(false);
  serve();
  const view = draw();

  const second = await view.findByRole("button", {
    name: "Fonte 2: Política de férias 2026, página 13",
  });
  second.focus();
  fireEvent.click(second);

  const sheet = await waitFor(() => {
    const element = document.querySelector<HTMLElement>(
      '[data-slot="sheet-content"]',
    );
    expect(element).not.toBeNull();
    return element as HTMLElement;
  });
  expect(sheet.getAttribute("data-side")).toBe("bottom");

  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() =>
    expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull(),
  );
  await waitFor(() => expect(document.activeElement).toBe(second));
});

test("a number with no source in the turn stays plain text, not a dead link", async () => {
  serve();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Streamdown
        components={markdownComponents}
        remarkPlugins={replyRemarkPlugins}
      >
        {"Uma resposta sem base[1]."}
      </Streamdown>
    </QueryClientProvider>,
  );

  await view.findByText(/Uma resposta sem base/);
  expect(view.queryByRole("button", { name: /Fonte/ })).toBeNull();
  expect(view.getByText("[1]")).toBeTruthy();
});
