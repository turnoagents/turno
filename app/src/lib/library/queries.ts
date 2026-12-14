import type { FilePreview } from "@openbot/shared/delivered-file";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import i18n from "@/i18n";
import { tryClient } from "@/lib/client";

/**
 * The Library (#325): every file a person can still see, one row per content, plus their personal
 * folders. The contract is the server's `GET /api/library`; this module only shapes it for React
 * Query and never invents a field.
 */
export type LibraryKind =
  | "pdf"
  | "image"
  | "document"
  | "spreadsheet"
  | "presentation"
  | "audio"
  | "video"
  | "markdown"
  | "code"
  | "html"
  | "none";

export type LibrarySender = {
  kind: "person" | "agent";
  name: string;
  agentId?: string;
};

export type LibraryConversation = {
  id: string;
  title: string;
  projectId?: string | null;
  projectName?: string | null;
};

export type LibraryFile = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: LibraryKind;
  firstSeenAt: string;
  lastSeenAt: string;
  sourceCount: number;
  conversationCount: number;
  sender: LibrarySender;
  conversation: LibraryConversation | null;
  conversations: { id: string; title: string }[];
  folder: { id: string; name: string } | null;
  downloadUrl: string;
  previewUrl: string;
};

export type LibraryPage = {
  files: LibraryFile[];
  nextCursor: string | null;
};

export type LibraryFolder = {
  id: string;
  name: string;
  parentId: string | null;
  fileCount: number;
};

export type LibraryFileDetail = {
  file: LibraryFile;
  sources: {
    attachmentId: string;
    channelId: string;
    channelTitle: string;
    projectId: string | null;
    projectName: string | null;
    name: string;
    mimeType: string;
    size: number;
    sentAt: string;
    sender: LibrarySender;
    downloadUrl: string;
    previewUrl: string;
  }[];
};

export type LibraryFilter = {
  q?: string;
  agentId?: string;
  conversationId?: string;
  projectId?: string;
  type?: LibraryKind;
  from?: string;
  to?: string;
  folderId?: string | "root";
  sender?: "any" | "person" | "agent";
};

export const libraryKeys = {
  all: ["library"] as const,
  list: (filter: LibraryFilter, limit: number) =>
    ["library", "list", filter, limit] as const,
  counts: (filter: LibraryFilter) => ["library", "counts", filter] as const,
  folders: ["library", "folders"] as const,
  file: (id: string) => ["library", "file", id] as const,
  preview: (url: string) => ["library", "preview", url] as const,
};

function queryString(filter: LibraryFilter, limit?: number): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter))
    if (value !== undefined && value !== "") params.set(key, String(value));
  if (limit !== undefined) params.set("limit", String(limit));
  return params.toString();
}

/** The sentence for a server refusal; the code is the contract, the message is not. */
export function libraryErrorText(error: unknown, fallback: string): string {
  const code =
    error instanceof Error && "body" in error
      ? ((error.body as { error?: { code?: string } } | undefined)?.error
          ?.code ?? "")
      : "";
  const known: Record<string, string> = {
    "library.invalid_filter": "That library filter is not valid.",
    "library.invalid_cursor": "That page of the library is no longer valid.",
    "library.invalid_body": "That library request was not valid.",
    "library.file_not_found": "That file no longer exists.",
    "library.file_not_ready":
      "That file is still being indexed. Try again in a moment.",
    "library.folder_not_found": "That folder no longer exists.",
    "library.folder_name_taken": "That folder name is already in use.",
    "library.folder_cycle": "A folder cannot be moved inside itself.",
    "library.folder_depth": "Folders can be nested up to four levels.",
    "library.internal": "The library is unavailable. Try again.",
  };
  return i18n.t(known[code] ?? fallback);
}

export async function libraryRequest<T>(
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await tryClient(path, options);
  const body = (await response.json().catch(() => undefined)) as
    | (T & { error?: { code?: string; message?: string } })
    | undefined;
  if (response.ok && body !== undefined) return body;
  const error = new Error(
    libraryErrorText(
      Object.assign(new Error("library"), { body }),
      "The library request failed.",
    ),
  ) as Error & { body?: unknown };
  error.body = body;
  throw error;
}

export function libraryPageQueryOptions(filter: LibraryFilter, limit = 60) {
  return infiniteQueryOptions({
    queryKey: libraryKeys.list(filter, limit),
    initialPageParam: "",
    queryFn: async ({ pageParam }): Promise<LibraryPage> => {
      const params = queryString(filter, limit);
      const cursor = pageParam
        ? `&cursor=${encodeURIComponent(pageParam)}`
        : "";
      return libraryRequest<LibraryPage>(`/api/library?${params}${cursor}`);
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/** One page large enough to count the loaded library by kind, agent and folder. */
export function libraryCountsQueryOptions(filter: LibraryFilter) {
  return queryOptions({
    queryKey: libraryKeys.counts(filter),
    queryFn: async () => {
      const params = queryString(filter, 200);
      return libraryRequest<LibraryPage>(`/api/library?${params}`);
    },
    staleTime: 30_000,
  });
}

export function libraryFoldersQueryOptions() {
  return queryOptions({
    queryKey: libraryKeys.folders,
    queryFn: async (): Promise<LibraryFolder[]> => {
      const body = await libraryRequest<{ folders: LibraryFolder[] }>(
        "/api/library/folders",
      );
      return body.folders;
    },
  });
}

export function libraryFileQueryOptions(id: string) {
  return queryOptions({
    queryKey: libraryKeys.file(id),
    queryFn: (): Promise<LibraryFileDetail> =>
      libraryRequest<LibraryFileDetail>(
        `/api/library/files/${encodeURIComponent(id)}`,
      ),
  });
}

/** The preview is the delivered-file panel's own JSON; the bytes stay on the download URL. */
export function libraryPreviewQueryOptions(url: string) {
  return queryOptions({
    queryKey: libraryKeys.preview(url),
    queryFn: async (): Promise<FilePreview | null> => {
      const response = await tryClient(url);
      if (!response.ok) return null;
      return (await response.json().catch(() => null)) as FilePreview | null;
    },
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}
