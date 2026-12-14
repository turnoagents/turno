import {
  MAX_OFFICE_PREVIEW_ROWS,
  type OfficeEditProposalResponse,
  type OfficeEditSelection,
} from "@openbot/shared/office";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronLeft,
  IconDeviceDesktop,
  IconDots,
  IconDownload,
  IconExternalLink,
  IconHistory,
  IconLock,
  IconMaximize,
  IconShare,
  IconUpload,
  IconWifiOff,
  IconX,
} from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { OfficeFileIcon } from "@/components/office/office-file-icon";
import { OfficeEditorSkeleton } from "@/components/office/office-preload";
import { OfficePresentationViewer } from "@/components/office/office-presentation-viewer";
import { OfficeShareModal } from "@/components/office/office-share-modal";
import { OfficeTargetedEditPanel } from "@/components/office/office-targeted-edit";
import { OfficeVersionHistoryPopover } from "@/components/office/office-version-history-popover";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  createOfficeSaveController,
  flushOfflineSnapshot,
  loadOfflineSnapshot,
  type OfficeSaveController,
  saveOfflineSnapshot,
} from "@/lib/office/offline-queue";
import {
  officeExportUrl,
  officeKeys,
  useAddOfficeComment,
  useOfficeDocument,
  useOfficeTargetedEdit,
  useOfficeVersions,
  useResolveOfficeComment,
  useRestoreOfficeVersion,
  useSaveOfficeSnapshot,
  useSheetTabLock,
  useUploadOfficeVersion,
} from "@/lib/office/queries";
import type {
  OfficeCollabPresence,
  OfficeDiffEntry,
  OfficeContentSnapshot as OfficeDocSnapshot,
  OfficeKind,
  OfficePermission,
} from "@/lib/office/view";
import { OfficeYjsProvider } from "@/lib/office/yjs-provider";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

/** How long an editor waits for the live room before it opens without it. */
const COLLAB_SYNC_WAIT_MS = 4000;

const TiptapDocEditor = lazy(
  () => import("@/components/office/tiptap-doc-editor"),
);
const UniverSheetEditor = lazy(
  () => import("@/components/office/univer-sheet-editor"),
);

/**
 * Full Office Editor Shell (#359) matching all 8 CEO-approved Figma case states:
 * 1. `loading` — skeleton only, zero spinner
 * 2. `no_access` — lock empty state + "Pedir acesso"
 * 3. `failed_open` — password-protected/corrupted state with "Baixar" and "Abrir no Excel/Word"
 * 4. `read_only` — blue banner + "Pedir para editar"
 * 5. `tab_locked` — yellow banner + "Pedir a vez" (with tab label "Custos · Iris")
 * 6. `offline` — yellow banner ("N mudanças esperando a conexão")
 * 7. `agent_conflict` — blue banner + "Desfazer" (person's edit wins)
 * 8. `large_sheet` — blue banner explaining first 10,000 rows are shown
 */

export interface OfficeEditorShellProps {
  docId: string;
  currentUserId?: string;
  currentUserName?: string;
  currentUserEmail?: string;
  fullScreen?: boolean;
  onExpandFullScreen?: (docId: string) => void;
  onClose?: () => void;
  onAskAgent?: (context: string) => void;
  onRequestAccess?: (docId: string) => void;
  onOpenNative?: (docId: string, filename: string, kind: OfficeKind) => void;
  /** Optional override for visual verification / error states */
  forcedFailure?: { reason: string; filename: string; kind: OfficeKind } | null;
  /** Visual verification of the agent-conflict banner without a live agent write. */
  forcedConflict?: string | null;
  /** Visual verification of the read-only state without a second person. */
  forcedPermission?: OfficePermission | null;
  /** Visual verification of the no-access state without a second person. */
  forcedNoAccess?: boolean;
  /** Visual verification of a tab lock held by somebody else. */
  forcedLock?: {
    sheetName: string;
    holderName: string;
    holderUserId: string;
  } | null;
}

export function OfficeEditorShell({
  docId,
  currentUserId,
  currentUserName,
  currentUserEmail,
  fullScreen = false,
  onExpandFullScreen,
  onClose,
  onAskAgent,
  onRequestAccess,
  onOpenNative,
  forcedFailure = null,
  forcedConflict = null,
  forcedPermission = null,
  forcedNoAccess = false,
  forcedLock = null,
}: OfficeEditorShellProps) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  // The full-screen route does not pass the person's details; take them from /api/me so the
  // share dialog and presence show the real name instead of a generic "Você".
  const meQuery = useQuery({
    ...currentUserQueryOptions(),
    enabled: !currentUserId || !currentUserName,
  });
  const actorUserId = currentUserId ?? meQuery.data?.id ?? undefined;
  const actorUserName = currentUserName ?? meQuery.data?.name ?? undefined;
  const actorUserEmail = currentUserEmail ?? meQuery.data?.email ?? undefined;
  const docQuery = useOfficeDocument(docId);
  const saveMutation = useSaveOfficeSnapshot(docId);
  const restoreMutation = useRestoreOfficeVersion(docId);
  const addCommentMutation = useAddOfficeComment(docId);
  const resolveCommentMutation = useResolveOfficeComment(docId);
  const uploadVersionMutation = useUploadOfficeVersion(docId);
  const targetedEdit = useOfficeTargetedEdit(docId);
  const tabLock = useSheetTabLock(docId);
  const [targetedSelection, setTargetedSelection] =
    useState<OfficeEditSelection | null>(null);
  const [targetedProposal, setTargetedProposal] =
    useState<OfficeEditProposalResponse | null>(null);
  const [targetedError, setTargetedError] = useState<string | null>(null);

  const [yjsProvider, setYjsProvider] = useState<OfficeYjsProvider | null>(
    null,
  );
  // Editors mount only once the room state has arrived, so nothing typed on
  // open lands in a copy that the live one then replaces.
  const [collab, setCollab] = useState<{
    ready: boolean;
    synced: boolean;
    seed: boolean;
  }>({ ready: false, synced: false, seed: false });
  const [livePresence, setLivePresence] = useState<OfficeCollabPresence[]>([]);
  const [offline, setOffline] = useState(
    typeof navigator !== "undefined" ? !navigator.onLine : false,
  );
  const [agentConflict, setAgentConflict] = useState<{
    message: string;
    at: number;
  } | null>(null);

  const [showVersions, setShowVersions] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [activeDiffVersionNumber, setActiveDiffVersionNumber] = useState<
    number | null
  >(null);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const [offlineStorageTooLarge, setOfflineStorageTooLarge] = useState(false);
  const [activeSheetName, setActiveSheetName] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const flushingRef = useRef(false);
  const saveMutationRef = useRef(saveMutation);
  saveMutationRef.current = saveMutation;
  const tRef = useRef(t);
  tRef.current = t;
  const serverVersion = docQuery.data?.document.currentVersion;
  const saveControllerRef = useRef<{
    docId: string;
    controller: OfficeSaveController;
  } | null>(null);

  const getSaveController = (initialVersion: number): OfficeSaveController => {
    if (
      saveControllerRef.current &&
      saveControllerRef.current.docId !== docId
    ) {
      saveControllerRef.current.controller.dispose();
      saveControllerRef.current = null;
    }
    if (!saveControllerRef.current) {
      saveControllerRef.current = {
        docId,
        controller: createOfficeSaveController({
          docId,
          initialVersion,
          debounceMs: 700,
          save: async (payload) => {
            const saved = await saveMutationRef.current.mutateAsync({
              snapshot: payload.snapshot,
              summary: payload.summary,
              baseVersion: payload.baseVersion,
              title: payload.title,
            });
            return { currentVersion: saved.document.currentVersion };
          },
          onOfflineCount: (count) => setPendingOfflineCount(count),
          onOfflineStorageFailed: (reason) =>
            setOfflineStorageTooLarge(reason !== null),
          onConflict: () => {
            setAgentConflict({
              message: tRef.current(
                "This file changed on the server while you were editing. Your local copy was kept.",
              ),
              at: Date.now(),
            });
          },
        }),
      };
    }
    return saveControllerRef.current.controller;
  };

  useEffect(() => {
    return () => {
      saveControllerRef.current?.controller.dispose();
      saveControllerRef.current = null;
    };
  }, []);

  const showDiffs = activeDiffVersionNumber !== null;
  const versionsQuery = useOfficeVersions(docId, showVersions || showDiffs);
  const conflictMessage = agentConflict?.message ?? forcedConflict;

  const tryFlushOfflineQueue = useRef<(() => Promise<void>) | null>(null);
  tryFlushOfflineQueue.current = async () => {
    if (flushingRef.current || serverVersion === undefined) return;
    const queued = loadOfflineSnapshot(docId);
    if (!queued) return;
    setPendingOfflineCount(queued.pendingCount);
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    flushingRef.current = true;
    try {
      const result = await flushOfflineSnapshot({
        docId,
        serverVersion,
        save: async (entry) => {
          const saved = await saveMutationRef.current.mutateAsync({
            snapshot: entry.snapshot,
            summary: entry.summary,
            baseVersion: entry.baseVersion,
            title: entry.title,
          });
          saveControllerRef.current?.controller.syncServerVersion(
            saved.document.currentVersion,
          );
          return saved;
        },
      });
      if (result.status === "flushed") {
        setPendingOfflineCount(0);
      } else if (result.status === "conflict") {
        setPendingOfflineCount(result.entry?.pendingCount ?? 1);
        setAgentConflict({
          message: t(
            "This file changed on the server while you were offline. Your local copy was kept.",
          ),
          at: Date.now(),
        });
      }
    } finally {
      flushingRef.current = false;
    }
  };

  useEffect(() => {
    const onOnline = () => {
      setOffline(false);
      void tryFlushOfflineQueue.current?.();
      void saveControllerRef.current?.controller.flushNow();
    };
    const onOffline = () => setOffline(true);
    const onBeforeUnload = () => {
      const pending = saveControllerRef.current?.controller.getPending();
      if (!pending) return;
      saveOfflineSnapshot({
        docId,
        snapshot: pending.snapshot,
        baseVersion: pending.baseVersion,
        title: pending.title,
        summary: pending.summary,
      });
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [docId]);

  useEffect(() => {
    if (serverVersion === undefined) return;
    saveControllerRef.current?.controller.syncServerVersion(serverVersion);
    void tryFlushOfflineQueue.current?.();
  }, [serverVersion]);

  const docLoaded = Boolean(docQuery.data);
  useEffect(() => {
    if (!docId || !docLoaded || typeof window === "undefined") return;
    const provider = new OfficeYjsProvider({
      docId,
      user: {
        id: currentUserId ?? "local",
        name: currentUserName ?? currentUserId ?? "Você",
      },
      onPresence: (next) => setLivePresence(next),
      onVersionSaved: () => {
        void qc.invalidateQueries({ queryKey: officeKeys.doc(docId) });
        void qc.invalidateQueries({ queryKey: officeKeys.versions(docId) });
      },
      onAgentConflict: (message) =>
        setAgentConflict({ message, at: Date.now() }),
      onSynced: (seed) =>
        setCollab((prev) =>
          prev.synced ? prev : { ready: true, synced: true, seed },
        ),
    });
    setYjsProvider(provider);
    // Offline or a slow server: open anyway after a short wait. Sheets keep
    // queued edits; the document stays read-only until the room answers.
    const fallback = setTimeout(
      () => setCollab((prev) => (prev.ready ? prev : { ...prev, ready: true })),
      COLLAB_SYNC_WAIT_MS,
    );
    return () => {
      clearTimeout(fallback);
      provider.destroy();
      setYjsProvider(null);
      setCollab({ ready: false, synced: false, seed: false });
    };
  }, [docId, docLoaded, currentUserId, currentUserName, qc]);

  // Case 2: no_access (404/403) — lock empty state + "Pedir acesso"
  const noAccessState = (
    <div
      className="grid h-full min-h-[360px] place-items-center bg-card p-6 text-center"
      data-slot="office-editor-no-access"
    >
      <div className="max-w-sm space-y-3">
        <div className="mx-auto grid size-12 place-items-center rounded-xl bg-muted text-muted-foreground">
          <IconLock aria-hidden="true" className="size-6" />
        </div>
        <h2 className="font-semibold text-base text-foreground">
          {t("You don't have access to this file")}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t("Ask the document owner for permission to view or edit.")}
        </p>
        <Button
          onClick={() => onRequestAccess?.(docId)}
          size="sm"
          type="button"
        >
          {t("Request access")}
        </Button>
      </div>
    </div>
  );
  if (forcedNoAccess) return noAccessState;

  // Case 1: loading — skeleton only, zero spinner (Figma rule)
  if (docQuery.isPending) {
    return <OfficeEditorSkeleton includeHeader />;
  }

  // Case 2: no_access (404/403) — lock empty state + "Pedir acesso"
  const errStatus = (docQuery.error as { status?: number } | null)?.status;
  if (errStatus === 404 || errStatus === 403) {
    return noAccessState;
  }

  // Case 3: failed_open (encrypted / corrupted / network failure)
  if (forcedFailure || docQuery.isError || !docQuery.data) {
    const failedKind: OfficeKind = forcedFailure?.kind ?? "xlsx";
    const failedName = forcedFailure?.filename ?? "documento.xlsx";
    const nativeApp =
      failedKind === "docx"
        ? t("Open in Word")
        : failedKind === "pptx"
          ? t("Open in PowerPoint")
          : t("Open in Excel");

    return (
      <div
        className="grid h-full min-h-[360px] place-items-center bg-card p-6 text-center"
        data-slot="office-editor-failed"
      >
        <div className="max-w-md space-y-3">
          <div className="mx-auto grid size-12 place-items-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
            <IconAlertTriangle aria-hidden="true" className="size-6" />
          </div>
          <h2 className="font-semibold text-base text-foreground">
            {t("Couldn't open this file in Turno")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {forcedFailure?.reason ??
              t("The file may be password-protected or corrupted.")}
          </p>
          <div className="flex items-center justify-center gap-2 pt-1">
            <Button
              render={(props) => (
                <a
                  {...props}
                  download={failedName}
                  href={officeExportUrl(docId)}
                />
              )}
              size="sm"
              variant="outline"
            >
              <IconDownload aria-hidden="true" className="size-4" />
              {t("Download")}
            </Button>
            {onOpenNative ? (
              <Button
                onClick={() => onOpenNative(docId, failedName, failedKind)}
                size="sm"
                type="button"
              >
                {nativeApp}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  const {
    document: doc,
    permission: dataPermission,
    locks: dataLocks,
    comments,
  } = docQuery.data;
  const permission = forcedPermission ?? dataPermission;
  const locks = forcedLock
    ? [
        ...dataLocks,
        {
          sheetId: "forced",
          sheetName: forcedLock.sheetName,
          holderUserId: forcedLock.holderUserId,
          holderName: forcedLock.holderName,
          expiresAt: new Date(Date.now() + 90_000).toISOString(),
        },
      ]
    : dataLocks;
  // The same person can have the file open in two windows: show them once.
  const presence = (
    livePresence.length > 0 ? livePresence : docQuery.data.presence
  ).filter((p, i, all) => all.findIndex((q) => q.actorId === p.actorId) === i);
  const canEdit = permission === "edit" || permission === "owner";
  const canComment = canEdit || permission === "comment";
  const isReadOnly = !canEdit || doc.kind === "pptx";
  const isSpreadsheet =
    doc.snapshot.kind === "xlsx" || doc.snapshot.kind === "csv";
  const versions = versionsQuery.data?.versions ?? [];
  const activeDiffVersion =
    activeDiffVersionNumber !== null
      ? (versions.find((v) => v.versionNumber === activeDiffVersionNumber) ??
        versions[0])
      : undefined;

  const currentSheet = isSpreadsheet
    ? (activeSheetName ??
      (doc.snapshot.kind === "xlsx" || doc.snapshot.kind === "csv"
        ? (doc.snapshot.sheets[0]?.name ?? null)
        : null))
    : null;

  const activeLock = currentSheet
    ? locks.find(
        (l) => l.sheetName === currentSheet && l.holderUserId !== currentUserId,
      )
    : undefined;

  const isLargeSheet =
    (doc.snapshot.kind === "xlsx" || doc.snapshot.kind === "csv") &&
    doc.snapshot.sheets.some(
      (s) => (s.totalRows ?? s.rows.length) > MAX_OFFICE_PREVIEW_ROWS,
    );

  const editedWhen = relativeTime(doc.updatedAt);
  const sheetCount =
    doc.snapshot.kind === "xlsx" || doc.snapshot.kind === "csv"
      ? doc.snapshot.sheets.length
      : 0;
  const wordCount =
    doc.snapshot.kind === "docx" ? (doc.snapshot.wordCount ?? 0) : 0;
  const fileDetails =
    doc.snapshot.kind === "xlsx" || doc.snapshot.kind === "csv"
      ? t(
          sheetCount === 1
            ? "Spreadsheet · {{count}} tab · edited {{when}}"
            : "Spreadsheet · {{count}} tabs · edited {{when}}",
          { count: sheetCount, when: editedWhen },
        )
      : doc.snapshot.kind === "docx"
        ? t(
            wordCount === 1
              ? "Document · {{count}} word · edited {{when}}"
              : "Document · {{count}} words · edited {{when}}",
            { count: wordCount, when: editedWhen },
          )
        : t("Presentation · edited {{when}}", { when: editedWhen });

  const changedCount = activeDiffVersion?.diffs.length ?? 0;
  const changesBanner =
    showDiffs && activeDiffVersion ? (
      <div
        className="flex h-9 shrink-0 items-center gap-2 border-emerald-500/20 border-b bg-emerald-500/10 pr-2 pl-3 text-(--text-strong) text-[12.5px]"
        data-slot="office-banner-changes"
        data-version={activeDiffVersion.versionNumber}
      >
        <span className="min-w-0 flex-1 truncate">
          {isSpreadsheet
            ? t(
                changedCount === 1
                  ? "Changes in version {{version}} · {{actor}} · {{when}} · {{count}} cell"
                  : "Changes in version {{version}} · {{actor}} · {{when}} · {{count}} cells",
                {
                  version: activeDiffVersion.versionNumber,
                  actor: activeDiffVersion.actorName,
                  when: relativeTime(activeDiffVersion.createdAt),
                  count: changedCount,
                },
              )
            : t(
                changedCount === 1
                  ? "Changes in version {{version}} · {{actor}} · {{when}} · {{count}} edit"
                  : "Changes in version {{version}} · {{actor}} · {{when}} · {{count}} edits",
                {
                  version: activeDiffVersion.versionNumber,
                  actor: activeDiffVersion.actorName,
                  when: relativeTime(activeDiffVersion.createdAt),
                  count: changedCount,
                },
              )}
        </span>
        {canEdit && activeDiffVersion.versionNumber > 1 ? (
          <button
            className="shrink-0 rounded-md border border-border bg-(--bg-surface) px-2.5 py-1 font-medium text-[12px] hover:bg-muted disabled:opacity-50"
            disabled={restoreMutation.isPending}
            onClick={() => {
              restoreMutation.mutate(activeDiffVersion.versionNumber - 1);
              setActiveDiffVersionNumber(null);
            }}
            type="button"
          >
            {t("Undo")}
          </button>
        ) : null}
        <button
          className="shrink-0 rounded-md border border-border bg-(--bg-surface) px-2.5 py-1 font-medium text-[12px] hover:bg-muted"
          onClick={() => setActiveDiffVersionNumber(null)}
          type="button"
        >
          {t("Close")}
        </button>
      </div>
    ) : null;

  const nativeAppLabel =
    doc.kind === "docx"
      ? t("Open in Word")
      : doc.kind === "pptx"
        ? t("Open in PowerPoint")
        : t("Open in Excel");

  const handleDownloadPdf = async () => {
    if (exportingPdf) return;
    setActionNotice(null);
    setExportingPdf(true);
    try {
      const url = officeExportUrl(
        doc.id,
        "pdf",
        isSpreadsheet ? (currentSheet ?? undefined) : undefined,
      );
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) {
        setActionNotice(t("PDF is not available right now"));
        return;
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      a.download = `${doc.title.replace(/\.[^.]+$/, "")}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 1000);
    } catch {
      setActionNotice(t("PDF is not available right now"));
    } finally {
      setExportingPdf(false);
    }
  };

  const handleUploadNewVersion = async (file: File) => {
    setActionNotice(null);
    try {
      const bytes = await file.arrayBuffer();
      await uploadVersionMutation.mutateAsync({
        fileName: file.name,
        mimeType: file.type || undefined,
        bytes,
      });
    } catch (err) {
      setActionNotice(
        err instanceof Error
          ? err.message
          : t("Could not upload the new version."),
      );
    }
  };

  const handleSnapshotChange = (
    next: OfficeDocSnapshot,
    summary: string,
    _diffs: OfficeDiffEntry[],
  ) => {
    const controller = getSaveController(doc.currentVersion);
    controller.syncServerVersion(doc.currentVersion);
    controller.schedule(
      { snapshot: next, summary, title: doc.title },
      { offline },
    );
  };

  const acceptExt =
    doc.kind === "docx" ? ".docx" : doc.kind === "csv" ? ".csv" : ".xlsx";

  return (
    <div
      className={cn(
        "flex h-full min-h-0 flex-1 flex-col bg-card text-foreground",
      )}
      data-slot="office-editor-shell"
    >
      {/* Hidden file input for "Upload new version…" */}
      <input
        accept={acceptExt}
        aria-hidden="true"
        className="hidden"
        data-slot="office-upload-version-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void handleUploadNewVersion(file);
        }}
        ref={uploadInputRef}
        tabIndex={-1}
        type="file"
      />

      {/* File header (Figma "Cabeçalho do arquivo": p 10/12/12/10, gap 8) */}
      <header
        className="flex shrink-0 items-center gap-2 border-border border-b py-2.5 pr-3 pl-2.5"
        data-slot="office-header"
      >
        {onClose ? (
          <button
            aria-label={t("Back to files")}
            className="grid size-[30px] shrink-0 place-items-center rounded-full bg-(--bg-muted) text-(--text-default) hover:bg-accent"
            onClick={onClose}
            title={t("Back to files")}
            type="button"
          >
            <IconChevronLeft aria-hidden="true" className="size-4" />
          </button>
        ) : null}
        <OfficeFileIcon kind={doc.kind} name={doc.title} size={32} />
        <div className="flex min-w-0 flex-1 flex-col">
          <h1
            className="truncate font-semibold text-(--text-strong) text-sm leading-5"
            title={doc.title}
          >
            {doc.title}
          </h1>
          <p className="truncate text-(--text-muted) text-xs leading-4">
            {saveMutation.isPending ? t("Saving…") : fileDetails}
          </p>
        </div>

        {presence.length > 0 ? (
          <div className="hidden shrink-0 items-center -space-x-1.5 sm:flex">
            {presence.slice(0, 4).map((p) => (
              <span
                className="grid size-6 place-items-center rounded-full border-(--bg-canvas) border-2 font-semibold text-[11px] text-white"
                key={p.actorId}
                style={{ backgroundColor: p.color }}
                title={p.name}
              >
                {p.name.slice(0, 1).toUpperCase()}
              </span>
            ))}
          </div>
        ) : null}

        <button
          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-border py-[5px] pr-3 pl-2.5 font-medium text-(--text-strong) text-[12.5px] hover:bg-muted max-sm:px-2"
          data-slot="office-share-button"
          onClick={() => setShowShare(true)}
          type="button"
        >
          <IconShare aria-hidden="true" className="size-4" />
          <span className="max-sm:sr-only">{t("Share")}</span>
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                aria-label={t("Open in…")}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-border py-[5px] pr-1.5 pl-2 text-(--text-strong) hover:bg-muted"
                title={t("Open in…")}
                type="button"
              />
            }
          >
            <IconExternalLink aria-hidden="true" className="size-4" />
            <IconChevronDown aria-hidden="true" className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-[280px] rounded-xl p-1.5"
            data-slot="office-open-in-menu"
          >
            {onOpenNative ? (
              <>
                <DropdownMenuItem
                  className="items-start gap-2.5 rounded-lg px-2.5 py-2"
                  onClick={() => onOpenNative(doc.id, doc.title, doc.kind)}
                >
                  <IconDeviceDesktop
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0"
                  />
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium text-(--text-strong) text-[13px]">
                      {nativeAppLabel}
                    </span>
                    <span className="text-(--text-muted) text-[11.5px]">
                      {t("App on this computer · saves back here")}
                    </span>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuItem
              className="gap-2.5 rounded-lg px-2.5 py-2 text-[13px]"
              render={<a download={doc.title} href={officeExportUrl(doc.id)} />}
            >
              <IconDownload aria-hidden="true" className="size-4 shrink-0" />
              {t("Download .{{ext}}", { ext: doc.kind })}
            </DropdownMenuItem>
            {doc.kind !== "pptx" ? (
              <DropdownMenuItem
                className="gap-2.5 rounded-lg px-2.5 py-2 text-[13px]"
                disabled={exportingPdf}
                onClick={() => void handleDownloadPdf()}
              >
                <IconDownload aria-hidden="true" className="size-4 shrink-0" />
                {t("Download as PDF")}
              </DropdownMenuItem>
            ) : null}
            {isSpreadsheet ? (
              <DropdownMenuItem
                className="gap-2.5 rounded-lg px-2.5 py-2 text-[13px]"
                render={
                  <a
                    download={`${doc.title.replace(/\.[^.]+$/, "")}.csv`}
                    href={officeExportUrl(
                      doc.id,
                      "csv",
                      currentSheet ?? undefined,
                    )}
                  />
                }
              >
                <IconDownload aria-hidden="true" className="size-4 shrink-0" />
                {t("Download this tab as .csv")}
              </DropdownMenuItem>
            ) : null}
            {canEdit && doc.kind !== "pptx" ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="items-start gap-2.5 rounded-lg px-2.5 py-2"
                  disabled={uploadVersionMutation.isPending}
                  onClick={() => uploadInputRef.current?.click()}
                >
                  <IconUpload
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0"
                  />
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium text-(--text-strong) text-[13px]">
                      {t("Upload new version…")}
                    </span>
                    <span className="text-(--text-muted) text-[11.5px]">
                      {t("From a file edited outside Turno")}
                    </span>
                  </span>
                </DropdownMenuItem>
              </>
            ) : null}
            {onOpenNative ? (
              <p className="px-2.5 pt-1.5 pb-1 text-(--text-muted) text-[11.5px] leading-4">
                {t(
                  "When you save in the app, Turno records a new version and tells whoever has the file open.",
                )}
              </p>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="relative flex shrink-0 items-center">
          <OfficeVersionHistoryPopover
            activeDiffVersionNumber={activeDiffVersionNumber}
            canEdit={canEdit}
            currentUserId={currentUserId}
            currentVersion={doc.currentVersion}
            isLoading={versionsQuery.isPending}
            isRestoring={restoreMutation.isPending}
            onOpenChange={setShowVersions}
            onRestoreVersion={(versionNumber) => {
              restoreMutation.mutate(versionNumber);
              setShowVersions(false);
            }}
            onShowChanges={(versionNumber) => {
              setActiveDiffVersionNumber(versionNumber);
            }}
            open={showVersions}
            versions={versions}
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-0 bottom-0 size-0"
            />
          </OfficeVersionHistoryPopover>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  aria-label={t("More actions")}
                  className="grid size-[30px] shrink-0 place-items-center rounded-full text-(--text-default) hover:bg-muted"
                  title={t("More actions")}
                  type="button"
                />
              }
            >
              <IconDots aria-hidden="true" className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={() =>
                  setActiveDiffVersionNumber((prev) =>
                    prev !== null ? null : doc.currentVersion,
                  )
                }
              >
                {showDiffs ? t("Hide changes") : t("See changes")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setShowVersions((v) => !v)}>
                <IconHistory aria-hidden="true" className="size-4" />
                {t("Version history")}
              </DropdownMenuItem>
              {!fullScreen && onExpandFullScreen ? (
                <DropdownMenuItem onClick={() => onExpandFullScreen(doc.id)}>
                  <IconMaximize aria-hidden="true" className="size-4" />
                  {t("Open full screen")}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {/* Action error notice (e.g. PDF unavailable or wrong uploaded file type) */}
      {actionNotice ? (
        <div
          className="flex items-center justify-between gap-2 border-amber-500/25 border-b bg-amber-500/10 px-4 py-2 text-amber-900 text-xs dark:text-amber-200"
          data-slot="office-banner-action-error"
        >
          <span>{actionNotice}</span>
          <button
            aria-label={t("Dismiss notice")}
            className="p-1 text-current opacity-70 hover:opacity-100"
            onClick={() => setActionNotice(null)}
            type="button"
          >
            <IconX aria-hidden="true" className="size-3.5" />
          </button>
        </div>
      ) : null}

      {/* Case 4: read_only — blue banner + "Pedir para editar" */}
      {!canEdit && doc.kind !== "pptx" ? (
        <div
          className="flex items-center justify-between gap-2 border-b border-sky-500/20 bg-sky-500/10 px-4 py-2 text-xs text-sky-900 dark:text-sky-200"
          data-slot="office-banner-readonly"
        >
          <span>{t("You're viewing in read-only mode.")}</span>
          <Button
            className="h-7 rounded-md px-2.5 text-xs"
            onClick={() => onRequestAccess?.(doc.id)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Request edit access")}
          </Button>
        </div>
      ) : null}

      {/* Case 5: tab_locked — yellow banner + "Pedir a vez" */}
      {activeLock ? (
        <div
          className="flex items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-xs text-amber-900 dark:text-amber-200"
          data-slot="office-banner-tab-locked"
        >
          <span>
            {t("{{name}} is editing the {{sheet}} sheet now.", {
              name: activeLock.holderName,
              sheet: activeLock.sheetName,
            })}
          </span>
          <Button
            className="h-7 rounded-md px-2.5 text-xs"
            onClick={() => tabLock.requestTurn.mutate(activeLock.sheetName)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Request control")}
          </Button>
        </div>
      ) : null}

      {/* Case 6: offline — yellow banner */}
      {offline || pendingOfflineCount > 0 || offlineStorageTooLarge ? (
        <div
          className="flex items-center gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-xs text-amber-900 dark:text-amber-200"
          data-slot="office-banner-offline"
        >
          <IconWifiOff aria-hidden="true" className="size-3.5 shrink-0" />
          <span>
            {offlineStorageTooLarge
              ? t(
                  "The local copy did not fit in browser storage. Keep this tab open until your changes finish saving.",
                )
              : pendingOfflineCount > 0
                ? t("{{count}} changes waiting for the connection", {
                    count: pendingOfflineCount,
                  })
                : t("Offline. Changes will sync when you reconnect.")}
          </span>
        </div>
      ) : null}

      {/* Case 7: agent_conflict — blue banner + "Desfazer" */}
      {conflictMessage ? (
        <div
          className="flex items-center justify-between gap-2 border-b border-sky-500/20 bg-sky-500/10 px-4 py-2 text-xs text-sky-900 dark:text-sky-200"
          data-slot="office-banner-agent-conflict"
        >
          <span>{conflictMessage}</span>
          <div className="flex items-center gap-1.5">
            {doc.currentVersion > 1 ? (
              <Button
                className="h-7 rounded-md px-2.5 text-xs"
                onClick={() => {
                  restoreMutation.mutate(doc.currentVersion - 1);
                  setAgentConflict(null);
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("Undo")}
              </Button>
            ) : null}
            <button
              aria-label={t("Dismiss notice")}
              className="p-1 text-current opacity-70 hover:opacity-100"
              onClick={() => setAgentConflict(null)}
              type="button"
            >
              <IconX aria-hidden="true" className="size-3.5" />
            </button>
          </div>
        </div>
      ) : null}

      {/* Case 8: large_sheet — blue banner */}
      {isLargeSheet ? (
        <div
          className="flex items-center justify-between gap-2 border-b border-sky-500/20 bg-sky-500/10 px-4 py-2 text-xs text-sky-900 dark:text-sky-200"
          data-slot="office-banner-large-sheet"
        >
          <span>
            {t("Showing the first 10,000 rows to keep the sheet fast.")}
          </span>
        </div>
      ) : null}

      {targetedSelection && canEdit ? (
        <OfficeTargetedEditPanel
          error={targetedError}
          isAccepting={targetedEdit.accept.isPending}
          isDiscarding={targetedEdit.discard.isPending}
          isProposing={targetedEdit.propose.isPending}
          onAccept={(editId) => {
            setTargetedError(null);
            targetedEdit.accept.mutate(editId, {
              onSuccess: () => {
                setTargetedProposal(null);
                setTargetedSelection(null);
              },
              onError: (err) => {
                setTargetedError(
                  err instanceof Error
                    ? err.message
                    : t("Could not apply the suggested change."),
                );
              },
            });
          }}
          onClose={() => {
            setTargetedProposal(null);
            setTargetedSelection(null);
            setTargetedError(null);
          }}
          onDiscard={(editId) => {
            setTargetedError(null);
            targetedEdit.discard.mutate(editId, {
              onSettled: () => {
                setTargetedProposal(null);
                setTargetedSelection(null);
              },
            });
          }}
          onPropose={(input) => {
            setTargetedError(null);
            targetedEdit.propose.mutate(input, {
              onSuccess: (proposal) => setTargetedProposal(proposal),
              onError: (err) => {
                setTargetedError(
                  err instanceof Error
                    ? err.message
                    : t("Could not generate a suggestion."),
                );
              },
            });
          }}
          proposal={targetedProposal}
          selection={targetedSelection}
        />
      ) : null}

      {/* Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {(doc.snapshot.kind === "xlsx" ||
            doc.snapshot.kind === "csv" ||
            doc.snapshot.kind === "docx") &&
          (!yjsProvider || !collab.ready) ? (
            <OfficeEditorSkeleton kind={doc.kind} />
          ) : doc.snapshot.kind === "xlsx" || doc.snapshot.kind === "csv" ? (
            <Suspense fallback={<OfficeEditorSkeleton kind={doc.kind} />}>
              <UniverSheetEditor
                changesBanner={changesBanner}
                currentUserId={currentUserId}
                diffMeta={
                  activeDiffVersion
                    ? {
                        actorName: activeDiffVersion.actorName,
                        createdAt: activeDiffVersion.createdAt,
                      }
                    : null
                }
                diffs={activeDiffVersion?.diffs ?? []}
                docId={doc.id}
                fullScreen={fullScreen}
                locks={locks}
                onAskAgent={
                  onAskAgent
                    ? (ref, sheetName) =>
                        onAskAgent(
                          t("About {{title}} ({{ref}}): ", {
                            title: doc.title,
                            ref: `${sheetName}!${ref}`,
                          }),
                        )
                    : undefined
                }
                onChange={handleSnapshotChange}
                onRequestTurn={(sheetName) =>
                  tabLock.requestTurn.mutate(sheetName)
                }
                onSelectSheet={setActiveSheetName}
                onTargetedEdit={
                  canEdit
                    ? (sel) => {
                        setTargetedProposal(null);
                        setTargetedError(null);
                        setTargetedSelection({
                          kind: "sheet_range",
                          sheetId: sel.sheetId,
                          range: sel.range,
                          selectedText: sel.selectedText,
                        });
                      }
                    : undefined
                }
                provider={yjsProvider}
                readOnly={isReadOnly}
                showDiffs={showDiffs}
                snapshot={doc.snapshot}
              />
            </Suspense>
          ) : doc.snapshot.kind === "docx" ? (
            <Suspense fallback={<OfficeEditorSkeleton kind="docx" />}>
              <TiptapDocEditor
                changesBanner={changesBanner}
                comments={comments}
                currentUserName={currentUserName ?? currentUserId ?? "Você"}
                diffMeta={
                  activeDiffVersion
                    ? {
                        versionNumber: activeDiffVersion.versionNumber,
                        actorName: activeDiffVersion.actorName,
                        createdAt: activeDiffVersion.createdAt,
                      }
                    : null
                }
                diffs={activeDiffVersion?.diffs ?? []}
                onAddComment={
                  canComment
                    ? (body, quote) =>
                        addCommentMutation.mutate({
                          body,
                          anchor: { kind: "doc", quote },
                        })
                    : undefined
                }
                onAskAgent={
                  onAskAgent
                    ? (selected) =>
                        onAskAgent(
                          t("About {{title}} ({{ref}}): ", {
                            title: doc.title,
                            ref: `"${selected.slice(0, 120)}"`,
                          }),
                        )
                    : undefined
                }
                onChange={handleSnapshotChange}
                onTargetedEdit={
                  canEdit
                    ? (selectedText) => {
                        setTargetedProposal(null);
                        setTargetedError(null);
                        setTargetedSelection({
                          kind: "doc_text",
                          selectedText,
                        });
                      }
                    : undefined
                }
                onResolveComment={(commentId, resolved) =>
                  resolveCommentMutation.mutate({ commentId, resolved })
                }
                presence={presence}
                provider={yjsProvider}
                readOnly={isReadOnly || !collab.synced}
                seed={collab.seed}
                showDiffs={showDiffs}
                snapshot={doc.snapshot}
                synced={collab.synced}
              />
            </Suspense>
          ) : doc.snapshot.kind === "pptx" ? (
            <OfficePresentationViewer
              onOpenExternal={
                onOpenNative
                  ? () => onOpenNative(doc.id, doc.title, "pptx")
                  : undefined
              }
              snapshot={doc.snapshot}
            />
          ) : null}
        </div>
      </div>

      {/* Share modal */}
      <OfficeShareModal
        currentUserEmail={actorUserEmail}
        currentUserId={actorUserId}
        currentUserName={actorUserName}
        docId={doc.id}
        fileName={doc.title}
        onOpenChange={setShowShare}
        open={showShare}
        permission={permission}
      />
    </div>
  );
}
