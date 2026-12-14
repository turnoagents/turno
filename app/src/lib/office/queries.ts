import type {
  OfficeCommentRecord,
  OfficeDocumentRecord,
  OfficeEditProposalResponse,
  OfficeEditSelection,
  OfficePresenceEntry,
  OfficeShareRecord,
  OfficeSheetLockRecord,
  OfficeVersionRecord,
} from "@openbot/shared/office";
import type {
  TargetedEditLocale,
  TargetedEditPreset,
} from "@openbot/shared/targeted-edit";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  type OfficeCollabPresence,
  type OfficeComment,
  type OfficeContentSnapshot,
  type OfficeDocumentDetail,
  type OfficePermission,
  type OfficeShareEntry,
  type OfficeSheetLock,
  type OfficeVersionEntry,
  toServerSnapshot,
  toViewComment,
  toViewDocument,
  toViewLocks,
  toViewPresence,
  toViewShare,
  toViewVersions,
} from "@/lib/office/view";
import { socketUrl } from "@/lib/socket-url";

export interface OfficeDocumentResponse {
  document: OfficeDocumentDetail;
  permission: OfficePermission;
  locks: OfficeSheetLock[];
  presence: OfficeCollabPresence[];
  comments: OfficeComment[];
}

export interface OfficeVersionListResponse {
  versions: OfficeVersionEntry[];
}

export interface OfficeSharesResponse {
  shares: OfficeShareEntry[];
  ownerId?: string;
  canManage?: boolean;
}

interface ServerDocumentResponse {
  document: OfficeDocumentRecord;
  role: OfficePermission;
  comments?: OfficeCommentRecord[];
  locks?: OfficeSheetLockRecord[];
  presence?: OfficePresenceEntry[];
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const err = new Error(
      typeof body?.error === "string"
        ? body.error
        : `Request failed (${res.status})`,
    ) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = typeof body?.code === "string" ? body.code : undefined;
    throw err;
  }
  return res.json() as Promise<T>;
}

function mapDocumentResponse(
  data: ServerDocumentResponse,
): OfficeDocumentResponse {
  const document = toViewDocument(data.document);
  return {
    document,
    permission: data.role,
    comments: (data.comments ?? []).map(toViewComment),
    locks: toViewLocks(data.locks ?? [], document),
    presence: toViewPresence(data.presence ?? []),
  };
}

export const officeKeys = {
  all: ["office"] as const,
  list: () => ["office", "list"] as const,
  doc: (id: string) => ["office", "doc", id] as const,
  versions: (id: string) => ["office", "versions", id] as const,
  shares: (id: string) => ["office", "shares", id] as const,
};

export function useOfficeDocument(docId: string | null | undefined) {
  return useQuery({
    queryKey: officeKeys.doc(docId ?? ""),
    enabled: Boolean(docId),
    retry: false,
    queryFn: async () =>
      mapDocumentResponse(
        await fetchJson<ServerDocumentResponse>(
          `/api/office/${encodeURIComponent(docId ?? "")}`,
        ),
      ),
  });
}

export function useOfficeVersions(
  docId: string | null | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: officeKeys.versions(docId ?? ""),
    enabled: Boolean(docId) && enabled,
    queryFn: async () => {
      const data = await fetchJson<{ versions: OfficeVersionRecord[] }>(
        `/api/office/${encodeURIComponent(docId ?? "")}/versions`,
      );
      return { versions: toViewVersions(data.versions) };
    },
  });
}

export function useOfficeShares(
  docId: string | null | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: officeKeys.shares(docId ?? ""),
    enabled: Boolean(docId) && enabled,
    queryFn: async () => {
      const data = await fetchJson<{
        shares: OfficeShareRecord[];
        ownerId?: string;
        canManage?: boolean;
      }>(`/api/office/${encodeURIComponent(docId ?? "")}/shares`);
      return {
        shares: data.shares.map(toViewShare),
        ownerId: data.ownerId,
        canManage: data.canManage,
      };
    },
  });
}

export function useOpenOfficeFile(options: {
  onOpened?: (document: OfficeDocumentDetail) => void;
}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      fileId: string;
      fileName: string;
      bytes: ArrayBuffer;
    }) => {
      const contentBase64 = arrayBufferToBase64(input.bytes);
      return mapDocumentResponse(
        await fetchJson<ServerDocumentResponse>("/api/office/open", {
          method: "POST",
          body: JSON.stringify({
            fileId: input.fileId,
            fileName: input.fileName,
            contentBase64,
          }),
        }),
      );
    },
    onSuccess: (res) => {
      qc.setQueryData(officeKeys.doc(res.document.id), res);
      options.onOpened?.(res.document);
    },
  });
}

export function useSaveOfficeSnapshot(docId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      snapshot: OfficeContentSnapshot;
      summary: string;
      baseVersion?: number;
      title?: string;
    }) => {
      const saved = await fetchJson<{
        document: OfficeDocumentRecord;
        version: OfficeVersionRecord;
      }>(`/api/office/${encodeURIComponent(docId)}`, {
        method: "PATCH",
        body: JSON.stringify({
          snapshot: toServerSnapshot(
            input.snapshot,
            input.title ?? "Documento",
          ),
          expectedVersion: input.baseVersion,
          summary: input.summary,
        }),
      });
      return {
        document: toViewDocument(saved.document),
        version: toViewVersions([saved.version])[0],
      };
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: officeKeys.doc(docId) });
      void qc.invalidateQueries({ queryKey: officeKeys.versions(docId) });
    },
  });
}

export function useRestoreOfficeVersion(docId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (versionNumber: number) => {
      const restored = await fetchJson<{
        document: OfficeDocumentRecord;
        version: OfficeVersionRecord;
      }>(
        `/api/office/${encodeURIComponent(docId)}/versions/${versionNumber}/restore`,
        { method: "POST" },
      );
      return {
        document: toViewDocument(restored.document),
        version: toViewVersions([restored.version])[0],
      };
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: officeKeys.doc(docId) });
      void qc.invalidateQueries({ queryKey: officeKeys.versions(docId) });
    },
  });
}

export function useAddOfficeComment(docId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      body: string;
      anchor: {
        kind?: string;
        quote?: string;
        sheetId?: string;
        ref?: string;
        blockId?: string;
      };
      parentId?: string | null;
    }) => {
      const type =
        input.anchor.kind === "doc" || !input.anchor.kind
          ? "block"
          : input.anchor.kind;
      const comment = await fetchJson<{ comment: OfficeCommentRecord }>(
        `/api/office/${encodeURIComponent(docId)}/comments`,
        {
          method: "POST",
          body: JSON.stringify({
            body: input.body,
            parentId: input.parentId ?? null,
            anchor: {
              type,
              quote: input.anchor.quote,
              sheetId: input.anchor.sheetId,
              ref: input.anchor.ref,
              blockId: input.anchor.blockId,
            },
          }),
        },
      );
      return { comment: toViewComment(comment.comment) };
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: officeKeys.doc(docId) });
    },
  });
}

export function useResolveOfficeComment(docId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { commentId: string; resolved: boolean }) => {
      const comment = await fetchJson<{ comment: OfficeCommentRecord }>(
        `/api/office/${encodeURIComponent(docId)}/comments/${encodeURIComponent(input.commentId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ resolved: input.resolved }),
        },
      );
      return { comment: toViewComment(comment.comment) };
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: officeKeys.doc(docId) });
    },
  });
}

export function useShareOfficeDocument(docId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      principalType: "person" | "project" | "channel";
      principalId: string;
      principalLabel?: string;
      permission: OfficePermission;
    }) => {
      const role = input.permission === "owner" ? "edit" : input.permission;
      const share = await fetchJson<{ share: OfficeShareRecord }>(
        `/api/office/${encodeURIComponent(docId)}/shares`,
        {
          method: "POST",
          body: JSON.stringify({
            scopeType: input.principalType,
            scopeId: input.principalId,
            scopeLabel: input.principalLabel?.trim() || input.principalId,
            role,
          }),
        },
      );
      return { share: toViewShare(share.share) };
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: officeKeys.shares(docId) });
    },
  });
}

export function useRemoveOfficeShare(docId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (shareId: string) => {
      await fetchJson<{ ok: boolean }>(
        `/api/office/${encodeURIComponent(docId)}/shares/${encodeURIComponent(shareId)}`,
        { method: "DELETE" },
      );
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: officeKeys.shares(docId) });
    },
  });
}

export function useUploadOfficeVersion(docId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      fileName: string;
      mimeType?: string;
      bytes: ArrayBuffer;
      summary?: string;
    }) => {
      const contentBase64 = arrayBufferToBase64(input.bytes);
      const saved = await fetchJson<{
        document: OfficeDocumentRecord;
        version: OfficeVersionRecord;
      }>(`/api/office/${encodeURIComponent(docId)}/upload-version`, {
        method: "POST",
        body: JSON.stringify({
          contentBase64,
          fileName: input.fileName,
          mimeType: input.mimeType,
          summary: input.summary,
        }),
      });
      return {
        document: toViewDocument(saved.document),
        version: toViewVersions([saved.version])[0],
      };
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: officeKeys.doc(docId) });
      void qc.invalidateQueries({ queryKey: officeKeys.versions(docId) });
    },
  });
}

export function useSheetTabLock(docId: string) {
  const qc = useQueryClient();
  const acquire = useMutation({
    mutationFn: (input: { sheetName: string }) =>
      fetchJson<{ acquired: boolean; lock: OfficeSheetLockRecord }>(
        `/api/office/${encodeURIComponent(docId)}/sheets/${encodeURIComponent(input.sheetName)}/lock`,
        { method: "POST" },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: officeKeys.doc(docId) });
    },
  });

  const release = useMutation({
    mutationFn: (sheetName: string) =>
      fetchJson<{ ok: boolean }>(
        `/api/office/${encodeURIComponent(docId)}/sheets/${encodeURIComponent(sheetName)}/lock`,
        { method: "DELETE" },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: officeKeys.doc(docId) });
    },
  });

  const requestTurn = useMutation({
    mutationFn: (sheetName: string) =>
      fetchJson<{ lock: OfficeSheetLockRecord | null }>(
        `/api/office/${encodeURIComponent(docId)}/sheets/${encodeURIComponent(sheetName)}/request-turn`,
        { method: "POST" },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: officeKeys.doc(docId) });
    },
  });

  return { acquire, release, requestTurn };
}

export function useOfficeTargetedEdit(docId: string) {
  const qc = useQueryClient();

  const propose = useMutation({
    mutationFn: async (input: {
      selection: OfficeEditSelection;
      instruction?: string;
      preset?: TargetedEditPreset;
      locale?: TargetedEditLocale;
    }) =>
      fetchJson<OfficeEditProposalResponse>(
        `/api/office/${encodeURIComponent(docId)}/edits`,
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      ),
  });

  const accept = useMutation({
    mutationFn: async (editId: string) => {
      const res = await fetchJson<{
        editId: string;
        status: "accepted";
        document: OfficeDocumentRecord;
        version: OfficeVersionRecord;
      }>(
        `/api/office/${encodeURIComponent(docId)}/edits/${encodeURIComponent(editId)}/accept`,
        { method: "POST" },
      );
      return {
        editId: res.editId,
        status: res.status,
        document: toViewDocument(res.document),
        version: toViewVersions([res.version])[0],
      };
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: officeKeys.doc(docId) });
      void qc.invalidateQueries({ queryKey: officeKeys.versions(docId) });
    },
  });

  const discard = useMutation({
    mutationFn: async (editId: string) =>
      fetchJson<{ editId: string; status: "discarded" }>(
        `/api/office/${encodeURIComponent(docId)}/edits/${encodeURIComponent(editId)}/discard`,
        { method: "POST" },
      ),
  });

  return { propose, accept, discard };
}

export function officeExportUrl(
  docId: string,
  format?: string,
  sheet?: string,
): string {
  const base = `/api/office/${encodeURIComponent(docId)}/export`;
  const params = new URLSearchParams();
  if (format) params.set("format", format);
  if (sheet) params.set("sheet", sheet);
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function useOfficeCollab(
  docId: string | null | undefined,
  enabled = true,
) {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  const [offline, setOffline] = useState(
    typeof navigator !== "undefined" ? !navigator.onLine : false,
  );
  const [presence, setPresence] = useState<OfficeCollabPresence[]>([]);
  const [agentConflict, setAgentConflict] = useState<{
    message: string;
    at: number;
  } | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  useEffect(() => {
    if (!docId || !enabled || typeof window === "undefined") return;
    const url = socketUrl(`/api/office/${encodeURIComponent(docId)}/ws`);

    let closed = false;
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(url);
      wsRef.current = ws;
      ws.onopen = () => {
        if (!closed) setConnected(true);
      };
      ws.onclose = () => {
        if (!closed) setConnected(false);
      };
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (msg?.type === "presence" && Array.isArray(msg.presence)) {
            setPresence(toViewPresence(msg.presence));
          } else if (
            msg?.type === "version_created" ||
            msg?.type === "version_saved" ||
            msg?.type === "comment_created"
          ) {
            void qc.invalidateQueries({ queryKey: officeKeys.doc(docId) });
            void qc.invalidateQueries({ queryKey: officeKeys.versions(docId) });
          } else if (msg?.type === "agent_conflict") {
            setAgentConflict({
              message:
                typeof msg.message === "string"
                  ? msg.message
                  : "O agente tentou editar enquanto você digitava. Sua edição foi mantida.",
              at: Date.now(),
            });
          }
        } catch {
          // Ignore malformed frame.
        }
      };
    } catch {
      setConnected(false);
    }

    return () => {
      closed = true;
      ws?.close();
      wsRef.current = null;
    };
  }, [docId, enabled, qc]);

  const sendCursor = (cursor: {
    sheetId?: string;
    cellRef?: string;
    blockId?: string;
  }) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "cursor", cursor }));
    }
  };

  return {
    connected,
    offline,
    presence,
    agentConflict,
    dismissAgentConflict: () => setAgentConflict(null),
    sendCursor,
  };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
