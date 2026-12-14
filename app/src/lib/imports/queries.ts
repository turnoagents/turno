import { tryClient } from "@/lib/client";
import {
  MOCK_SOURCES,
  mockEmptyPreview,
  mockPreview,
  mockReport,
} from "./mock";
import {
  ImportRefusedError,
  type ImportPreview,
  type ImportReport,
  type ImportSource,
  type ImportSourceRef,
} from "./types";

/**
 * The one place the import screen talks to the server.
 *
 * The contract is the one in `server/src/import/preview-routes.ts`: both routes take
 * `{ source: { kind: "staged", id } }`, the preview is a summary paged by `?after=`, and the apply
 * is admin-only and takes the conversations to leave out. Until the route is in this tree,
 * `?mock=1` in dev answers with the same shape; every screen goes through these functions, so
 * swapping the mock for the route is this file only. The mock is dev-only on purpose: a built app
 * must never show a made-up import.
 */

export type MockMode = "ready" | "slow" | "empty" | "error" | null;

export function mockMode(): MockMode {
  if (typeof window === "undefined" || import.meta.env?.DEV !== true)
    return null;
  const value = new URLSearchParams(window.location.search).get("mock");
  if (value === "1" || value === "ready") return "ready";
  if (value === "slow" || value === "empty" || value === "error") return value;
  return null;
}

const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function refusal(response: Response): Promise<ImportRefusedError> {
  const body = (await response.json().catch(() => null)) as {
    code?: unknown;
    error?: unknown;
    message?: unknown;
  } | null;
  const code =
    typeof body?.code === "string"
      ? body.code
      : `import.http_${response.status}`;
  const message =
    typeof body?.message === "string"
      ? body.message
      : typeof body?.error === "string"
        ? body.error
        : undefined;
  return new ImportRefusedError(code, message);
}

export async function fetchImportSources(): Promise<ImportSource[]> {
  if (mockMode()) return MOCK_SOURCES;
  const response = await tryClient("/api/imports/sources");
  if (!response.ok) throw await refusal(response);
  const body = (await response.json()) as { sources?: ImportSource[] };
  return body.sources ?? [];
}

export async function previewImport(
  source: ImportSourceRef,
  after = 0,
): Promise<ImportPreview> {
  const mock = mockMode();
  if (mock === "error") {
    await wait(350);
    throw new ImportRefusedError(
      "import.failed",
      "The import preview could not be read.",
    );
  }
  if (mock === "empty") {
    await wait(350);
    return mockEmptyPreview();
  }
  if (mock === "slow") {
    await wait(3000);
    return mockPreview();
  }
  if (mock === "ready") {
    await wait(450);
    return mockPreview();
  }
  const query = after > 0 ? `?after=${after}` : "";
  const response = await tryClient(`/api/imports/preview${query}`, {
    method: "POST",
    body: { source },
  });
  if (!response.ok) throw await refusal(response);
  return (await response.json()) as ImportPreview;
}

export async function applyImport(
  source: ImportSourceRef,
  exclude: string[],
): Promise<ImportReport> {
  const mock = mockMode();
  if (mock) {
    await wait(850);
    if (mock === "error") throw new ImportRefusedError("import.failed");
    return mockReport(mock === "empty" ? mockEmptyPreview() : mockPreview());
  }
  const response = await tryClient("/api/imports/apply", {
    method: "POST",
    body: { source, exclude },
  });
  if (!response.ok) throw await refusal(response);
  return (await response.json()) as ImportReport;
}
