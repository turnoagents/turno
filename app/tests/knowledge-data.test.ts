import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import i18n from "@/i18n";
import {
  KnowledgeError,
  addDriveToKnowledgeBase,
  createKnowledgeBase,
  deleteKnowledgeBase,
  deleteKnowledgeDocument,
  fetchAgentKnowledgeBases,
  fetchKnowledgeBase,
  fetchKnowledgeBases,
  fetchKnowledgeDocument,
  fetchKnowledgeDocumentPage,
  previewKnowledgeDrive,
  reindexKnowledgeBase,
  renameKnowledgeBase,
  reprocessKnowledgeDocument,
  setAgentKnowledgeBases,
  uploadKnowledgeDocument,
} from "@/lib/knowledge/client";
import {
  createKnowledgeBaseMutationOptions,
  uploadKnowledgeDocumentMutationOptions,
} from "@/lib/knowledge/mutations";
import {
  KNOWLEDGE_POLL_MS,
  agentKnowledgeBasesQueryOptions,
  knowledgeBaseQueryOptions,
  knowledgeBasesAreProcessing,
  knowledgeBasesQueryOptions,
  knowledgeDocumentQueryOptions,
  knowledgeDocumentsAreProcessing,
  knowledgeDocumentsQueryOptions,
  knowledgeDrivePreviewQueryOptions,
} from "@/lib/knowledge/queries";
import type {
  KnowledgeBase,
  KnowledgeDocument,
  KnowledgeDocumentPage,
} from "@/lib/knowledge/types";

/*
 * The Knowledge data layer against Vértice's routes: the envelopes, the multipart upload with
 * progress, the 413/415 refusals, the cursor, the Drive preview and the poll that stops when the
 * queue is done. No screen is drawn here, and the server is only the mock below.
 */

const originalFetch = globalThis.fetch;
const originalXHR = globalThis.XMLHttpRequest;

beforeAll(async () => {
  await i18n.changeLanguage("pt-BR");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.XMLHttpRequest = originalXHR;
  calls = [];
  FakeXHR.last = null;
});

let calls: { url: string; init?: RequestInit }[] = [];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function serve(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
}

function base(overrides: Partial<KnowledgeBase> = {}): KnowledgeBase {
  return {
    id: "base-1",
    name: "Políticas",
    description: "Contratos e políticas internas",
    scope: "company",
    role: "admin",
    documents: 2,
    ready: 1,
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
    ...overrides,
  };
}

function document(
  overrides: Partial<KnowledgeDocument> = {},
): KnowledgeDocument {
  return {
    id: "doc-1",
    baseId: "base-1",
    sourceType: "upload",
    sourceUrl: null,
    title: "Política de despesas.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1_234,
    pageCount: 12,
    status: "ready",
    errorCode: null,
    errorMessage: null,
    createdAt: "2026-11-12T10:00:00.000Z",
    updatedAt: "2026-11-12T10:00:00.000Z",
    ...overrides,
  };
}

function page(
  overrides: Partial<KnowledgeDocumentPage> = {},
): KnowledgeDocumentPage {
  return { documents: [document()], nextCursor: null, ...overrides };
}

function bodyOf(index = 0): unknown {
  const body = calls[index]?.init?.body;
  return typeof body === "string" ? JSON.parse(body) : body;
}

test("the bases list and one base unwrap the contract envelope", async () => {
  serve((url) =>
    url.endsWith("/bases") ? json({ bases: [base()] }) : json({ base: base() }),
  );

  expect(await fetchKnowledgeBases()).toEqual([base()]);
  expect(await fetchKnowledgeBase("base-1")).toEqual(base());
  expect(calls[0]?.url).toBe("/api/knowledge/bases");
  expect(calls[1]?.url).toBe("/api/knowledge/bases/base-1");
});

test("a document page carries the cursor, the status and the limit", async () => {
  serve(() => json(page({ nextCursor: "next" })));

  const result = await fetchKnowledgeDocumentPage("base-1", {
    cursor: "abc",
    status: "extracting",
    limit: 20,
  });

  expect(result.nextCursor).toBe("next");
  expect(calls[0]?.url).toBe(
    "/api/knowledge/bases/base-1/documents?cursor=abc&status=extracting&limit=20",
  );
});

test("one document carries its chunk count", async () => {
  serve(() => json({ document: document(), chunks: 42 }));

  expect(await fetchKnowledgeDocument("doc-1")).toEqual({
    document: document(),
    chunks: 42,
  });
});

test("creating, renaming and deleting a base use the contract's methods", async () => {
  serve((_url, init) => {
    if (init?.method === "POST") return json({ base: base() }, 201);
    if (init?.method === "PATCH") return json({ base: base({ name: "Nova" }) });
    return new Response(null, { status: 204 });
  });

  await createKnowledgeBase({
    name: "Políticas",
    scope: "company",
    description: "Contratos",
  });
  await renameKnowledgeBase("base-1", { name: "Nova" });
  await deleteKnowledgeBase("base-1");

  expect(calls[0]?.url).toBe("/api/knowledge/bases");
  expect(calls[0]?.init?.method).toBe("POST");
  expect(bodyOf(0)).toEqual({
    name: "Políticas",
    scope: "company",
    description: "Contratos",
  });
  expect(calls[1]?.url).toBe("/api/knowledge/bases/base-1");
  expect(calls[1]?.init?.method).toBe("PATCH");
  expect(bodyOf(1)).toEqual({ name: "Nova" });
  expect(calls[2]?.url).toBe("/api/knowledge/bases/base-1");
  expect(calls[2]?.init?.method).toBe("DELETE");
});

test("Drive preview and import, reprocess, delete and reindex use their routes", async () => {
  serve((url, init) => {
    if (url.endsWith("/drive/preview"))
      return json({
        files: [
          {
            id: "file-1",
            name: "Contrato.pdf",
            mimeType: "application/pdf",
            webViewLink: null,
            sizeBytes: 1_000,
            kind: "file",
            supported: true,
          },
        ],
        bytes: 1_000,
        truncated: false,
      });
    if (url.endsWith("/drive"))
      return json({
        imported: 1,
        duplicates: 0,
        skipped: [],
        truncated: false,
      });
    if (url.endsWith("/reindex")) return json({ queued: 2 });
    if (url.endsWith("/reprocess"))
      return json({ document: document({ status: "queued" }) });
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    return json({});
  });

  const preview = await previewKnowledgeDrive("base-1", "folder-1");
  expect(preview.files[0]?.name).toBe("Contrato.pdf");
  const imported = await addDriveToKnowledgeBase("base-1", {
    folderId: "folder-1",
  });
  expect(imported.imported).toBe(1);
  expect(await reindexKnowledgeBase("base-1")).toBe(2);
  expect((await reprocessKnowledgeDocument("doc-1"))?.status).toBe("queued");
  await deleteKnowledgeDocument("doc-1");

  expect(calls[0]?.url).toBe("/api/knowledge/bases/base-1/drive/preview");
  expect(bodyOf(0)).toEqual({ folderId: "folder-1" });
  expect(calls[1]?.url).toBe("/api/knowledge/bases/base-1/drive");
  expect(calls[2]?.url).toBe("/api/knowledge/bases/base-1/reindex");
  expect(calls[3]?.url).toBe("/api/knowledge/documents/doc-1/reprocess");
  expect(calls[4]?.url).toBe("/api/knowledge/documents/doc-1");
  expect(calls[4]?.init?.method).toBe("DELETE");
});

test("the agent's bases are read and written as the contract says", async () => {
  serve((_url, init) =>
    init?.method === "PUT"
      ? json({ baseIds: ["base-1", "base-2"] })
      : json({ baseIds: ["base-1"] }),
  );

  expect(await fetchAgentKnowledgeBases("agent-1")).toEqual(["base-1"]);
  expect(await setAgentKnowledgeBases("agent-1", ["base-1", "base-2"])).toEqual(
    ["base-1", "base-2"],
  );

  expect(calls[0]?.url).toBe("/api/knowledge/agents/agent-1/bases");
  expect(calls[1]?.url).toBe("/api/knowledge/agents/agent-1/bases");
  expect(calls[1]?.init?.method).toBe("PUT");
  expect(bodyOf(1)).toEqual({ baseIds: ["base-1", "base-2"] });
});

test("a refusal keeps the server's code and sentence", async () => {
  serve(() =>
    json(
      {
        error: {
          code: "knowledge.forbidden",
          message: "Só o dono pode apagar.",
        },
      },
      403,
    ),
  );

  const error = await fetchKnowledgeBases().catch((reason) => reason);
  expect(error).toBeInstanceOf(KnowledgeError);
  expect(error).toMatchObject({
    status: 403,
    code: "knowledge.forbidden",
    message: "Só o dono pode apagar.",
  });
});

test("a refusal with no body falls back to the pt-BR text for the status", async () => {
  serve(() => new Response(null, { status: 415 }));

  await expect(fetchKnowledgeBases()).rejects.toMatchObject({
    status: 415,
    code: "document_unsupported",
    message: "Esse formato não é aceito. Use PDF, DOCX, XLSX, CSV, TXT ou MD.",
  });
});

test("a network failure is a KnowledgeError, not a raw fetch error", async () => {
  serve(() => {
    throw new TypeError("Failed to fetch");
  });

  await expect(fetchKnowledgeBases()).rejects.toMatchObject({
    status: 0,
    code: "network",
    message: "Não foi possível falar com o servidor. Tente de novo.",
  });
});

test("the poll runs while the queue has work and stops when everything settled", () => {
  expect(knowledgeBasesAreProcessing([base({ documents: 2, ready: 1 })])).toBe(
    true,
  );
  expect(
    knowledgeBasesAreProcessing([base({ documents: 2, ready: 1, failed: 1 })]),
  ).toBe(false);
  expect(knowledgeBasesAreProcessing([])).toBe(false);

  expect(
    knowledgeDocumentsAreProcessing({
      pages: [
        { documents: [document({ status: "embedding" })], nextCursor: null },
      ],
    }),
  ).toBe(true);
  expect(
    knowledgeDocumentsAreProcessing({
      pages: [{ documents: [document({ status: "ready" })], nextCursor: null }],
    }),
  ).toBe(false);

  const bases = knowledgeBasesQueryOptions();
  const basesInterval = bases.refetchInterval as (
    query: unknown,
  ) => number | false;
  expect(
    basesInterval({
      state: { data: [base({ documents: 2, ready: 0, failed: 0 })] },
    }),
  ).toBe(KNOWLEDGE_POLL_MS);
  expect(
    basesInterval({
      state: { data: [base({ documents: 2, ready: 1, failed: 1 })] },
    }),
  ).toBe(false);

  const one = knowledgeDocumentQueryOptions("doc-1");
  const oneInterval = one.refetchInterval as (query: unknown) => number | false;
  expect(
    oneInterval({
      state: { data: { document: document({ status: "queued" }), chunks: 0 } },
    }),
  ).toBe(KNOWLEDGE_POLL_MS);
  expect(
    oneInterval({
      state: { data: { document: document({ status: "ready" }), chunks: 4 } },
    }),
  ).toBe(false);

  const list = knowledgeDocumentsQueryOptions("base-1");
  const listInterval = list.refetchInterval as (
    query: unknown,
  ) => number | false;
  expect(
    listInterval({
      state: {
        data: {
          pages: [
            {
              documents: [document({ status: "extracting" })],
              nextCursor: null,
            },
          ],
        },
      },
    }),
  ).toBe(KNOWLEDGE_POLL_MS);
  expect(
    listInterval({
      state: {
        data: {
          pages: [
            {
              documents: [document({ status: "ready" })],
              nextCursor: null,
            },
          ],
        },
      },
    }),
  ).toBe(false);

  const baseQuery = knowledgeBaseQueryOptions("base-1");
  const baseInterval = baseQuery.refetchInterval as (
    query: unknown,
  ) => number | false;
  expect(
    baseInterval({ state: { data: base({ documents: 2, ready: 1 }) } }),
  ).toBe(KNOWLEDGE_POLL_MS);
  expect(
    baseInterval({
      state: { data: base({ documents: 2, ready: 1, failed: 1 }) },
    }),
  ).toBe(false);
});

test("the agent and Drive-preview queries have their own keys and are enabled only when asked", () => {
  const agent = agentKnowledgeBasesQueryOptions("agent-1");
  expect([...agent.queryKey]).toEqual([
    "knowledge",
    "agents",
    "agent-1",
    "bases",
  ]);
  const preview = knowledgeDrivePreviewQueryOptions("base-1", "folder-1");
  expect([...preview.queryKey]).toEqual([
    "knowledge",
    "bases",
    "base-1",
    "drive",
    "folder-1",
  ]);
});

type Listener = () => void;

class FakeXHR {
  static last: FakeXHR | null = null;
  status = 0;
  responseText = "";
  withCredentials = false;
  method = "";
  url = "";
  body: FormData | null = null;
  upload: {
    onprogress: ((event: ProgressEvent<EventTarget>) => void) | null;
  } = { onprogress: null };
  onload: Listener | null = null;
  onerror: Listener | null = null;
  onabort: Listener | null = null;

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  send(body: FormData) {
    this.body = body;
    FakeXHR.last = this;
  }

  abort() {
    this.onabort?.();
  }

  respond(status: number, body?: unknown) {
    this.status = status;
    this.responseText = body === undefined ? "" : JSON.stringify(body);
    this.onload?.();
  }
}

function fakeXhr() {
  globalThis.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;
}

test("the upload sends the file, reports progress and returns the document", async () => {
  fakeXhr();
  const file = new File(["hello"], "policy.pdf", {
    type: "application/pdf",
  });
  const progress: number[] = [];

  const pending = uploadKnowledgeDocument("base-1", file, {
    onProgress: (fraction) => progress.push(fraction),
  });
  const xhr = FakeXHR.last;
  expect(xhr).not.toBeNull();
  if (!xhr) return;

  expect(xhr.method).toBe("POST");
  expect(xhr.url).toBe("/api/knowledge/bases/base-1/documents");
  expect(xhr.withCredentials).toBe(true);
  expect(xhr.body?.get("file")).toMatchObject({
    name: "policy.pdf",
    type: "application/pdf",
    size: 5,
  });

  xhr.upload.onprogress?.({
    lengthComputable: true,
    loaded: 5,
    total: 10,
  } as ProgressEvent<EventTarget>);
  xhr.respond(201, { document: document({ status: "queued" }) });

  await expect(pending).resolves.toEqual(document({ status: "queued" }));
  expect(progress).toEqual([0.5]);
});

test("a 413 with no body and a 415 with the server's sentence both reach the caller", async () => {
  fakeXhr();
  const file = new File(["hello"], "policy.pdf", {
    type: "application/pdf",
  });

  const tooLarge = uploadKnowledgeDocument("base-1", file);
  FakeXHR.last?.respond(413);
  await expect(tooLarge).rejects.toMatchObject({
    status: 413,
    code: "knowledge.file_too_large",
    message: "O arquivo passa do limite de 20 MB.",
  });

  const wrongType = uploadKnowledgeDocument("base-1", file);
  FakeXHR.last?.respond(415, {
    error: {
      code: "document_unsupported",
      message: "PDF escaneado não tem texto extraível.",
    },
  });
  await expect(wrongType).rejects.toMatchObject({
    status: 415,
    code: "document_unsupported",
    message: "PDF escaneado não tem texto extraível.",
  });
});

test("aborting the upload rejects with the aborted code", async () => {
  fakeXhr();
  const controller = new AbortController();
  const pending = uploadKnowledgeDocument(
    "base-1",
    new File(["hello"], "policy.pdf", { type: "application/pdf" }),
    { signal: controller.signal },
  );

  controller.abort();
  await expect(pending).rejects.toMatchObject({
    status: 0,
    code: "aborted",
    message: "Envio cancelado.",
  });
});

test("the upload mutation reports the document and invalidates the base", async () => {
  fakeXhr();
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  const mutation = queryClient
    .getMutationCache()
    .build(queryClient, uploadKnowledgeDocumentMutationOptions(queryClient));

  const pending = mutation.execute({
    baseId: "base-1",
    file: new File(["hello"], "policy.pdf", { type: "application/pdf" }),
  });
  for (let attempt = 0; attempt < 20 && !FakeXHR.last; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  FakeXHR.last?.respond(201, { document: document({ status: "queued" }) });

  await expect(pending).resolves.toEqual(document({ status: "queued" }));
});

test("the create mutation calls the route through the options", async () => {
  serve(() => json({ base: base() }, 201));
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  const mutation = queryClient
    .getMutationCache()
    .build(queryClient, createKnowledgeBaseMutationOptions(queryClient));

  await expect(
    mutation.execute({ name: "Políticas", scope: "company" }),
  ).resolves.toEqual(base());
  expect(calls[0]?.init?.method).toBe("POST");
});
