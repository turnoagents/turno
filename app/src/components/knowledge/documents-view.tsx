import {
  IconAlertTriangle,
  IconBook,
  IconChevronDown,
  IconDots,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconRobot,
  IconSearch,
  IconTrash,
} from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DeleteBaseDialog } from "@/components/knowledge/delete-base-dialog";
import { DriveImportColumn } from "@/components/knowledge/drive-sheet";
import { GoogleDriveMark } from "@/components/knowledge/google-drive-mark";
import {
  KnowledgeRailHeading,
  KnowledgeRailRow,
  KnowledgeShell,
} from "@/components/knowledge/knowledge-shell";
import { NewBaseDialog } from "@/components/knowledge/new-base-dialog";
import {
  KindTag,
  KnowledgeDocumentColumn,
  KnowledgeDocumentMenu,
  KnowledgeDocumentTitle,
} from "@/components/knowledge/preview-sheet";
import { RenameBaseDialog } from "@/components/knowledge/rename-base-dialog";
import { SearchDialog } from "@/components/knowledge/search-dialog";
import {
  KnowledgeBaseStateChip,
  KnowledgeDocumentStateChip,
  KnowledgeNote,
} from "@/components/knowledge/status";
import { UploadArea } from "@/components/knowledge/upload-area";
import { WhoConsultsBand } from "@/components/knowledge/who-consults";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FilterChip } from "@/components/ui/filter-chip";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { knowledgeErrorText } from "@/lib/knowledge/errors";
import {
  formatKnowledgeBytes,
  knowledgeDocumentKind,
} from "@/lib/knowledge/format";
import {
  deleteKnowledgeDocumentMutationOptions,
  reprocessKnowledgeDocumentMutationOptions,
} from "@/lib/knowledge/mutations";
import {
  knowledgeBaseQueryOptions,
  knowledgeBasesQueryOptions,
  knowledgeDocumentsQueryOptions,
} from "@/lib/knowledge/queries";
import {
  KNOWLEDGE_MAX_BASE_BYTES,
  type KnowledgeBase,
  type KnowledgeDocument,
} from "@/lib/knowledge/types";
import { shortWhen } from "@/lib/short-when";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Knowledge › Documentos as the CEO approved it (Figma 162:376268): the collections in the rail,
 * company first and then the person's own, and the open collection beside them as a table with the
 * drop area under it. `/knowledge/documents` opens the first collection; a collection's own address
 * opens that one.
 */
export function DocumentsView({ baseId }: { baseId?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const me = useQuery(currentUserQueryOptions()).data;
  const bases = useQuery(knowledgeBasesQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const selectedAgent = (agents.data ?? []).find((a) => a.id === agentFilter);
  /*
   * A COMPANY BASE IS A TEAM IDEA, SO SOLO DOES NOT OFFER IT (CEO, 15/11). The edition decides
   * whether a company exists at all; the role decides who may create one where it does.
   */
  const personalEdition =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const canCreateCompany = me?.role === "admin" && !personalEdition;
  const personal = bases.data?.filter((base) => base.scope === "person") ?? [];
  const company = canCreateCompany
    ? (bases.data?.filter((base) => base.scope === "company") ?? [])
    : [];
  const selectedId = baseId ?? company[0]?.id ?? personal[0]?.id ?? null;
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const [driveOpen, setDriveOpen] = useState(false);
  const [openDocument, setOpenDocument] = useState<KnowledgeDocument | null>(
    null,
  );
  const [deletingDocument, setDeletingDocument] =
    useState<KnowledgeDocument | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const reprocessFromColumn = useMutation(
    reprocessKnowledgeDocumentMutationOptions(queryClient),
  );
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const selected = useQuery({
    ...knowledgeBaseQueryOptions(selectedId ?? ""),
    enabled: selectedId !== null,
  });
  const canManage =
    selected.data?.role === "owner" || selected.data?.role === "admin";
  const columnOpen = driveOpen || openDocument !== null;
  const openBase = (base: KnowledgeBase) => {
    setOpenDocument(null);
    setDriveOpen(false);
    void navigate({
      to: "/knowledge/documents/$baseId",
      params: { baseId: base.id },
    });
  };
  const openDrive = () => {
    setOpenDocument(null);
    setDriveOpen(true);
  };
  const reprocessOpen = () => {
    if (!openDocument) return;
    reprocessFromColumn.mutate(
      { baseId: openDocument.baseId, documentId: openDocument.id },
      {
        onError: (reason) =>
          toast.add({
            title: knowledgeErrorText(
              null,
              reason instanceof Error ? reason.message : null,
            ),
            type: "error",
          }),
      },
    );
  };
  const detail =
    driveOpen && selectedId ? (
      <DriveImportColumn
        baseId={selectedId}
        key={`drive-${selectedId}`}
        onClose={() => setDriveOpen(false)}
        onImported={(result) =>
          setNotice(
            result.imported === 1
              ? t("{{count}} file entered the queue.", {
                  count: result.imported,
                })
              : t("{{count}} files entered the queue.", {
                  count: result.imported,
                }),
          )
        }
      />
    ) : openDocument && selected.data ? (
      <KnowledgeDocumentColumn
        base={selected.data}
        canManage={canManage}
        document={openDocument}
        key={openDocument.id}
        onReprocess={reprocessOpen}
      />
    ) : null;

  const railRow = (base: KnowledgeBase) => (
    <KnowledgeRailRow
      active={base.id === selectedId}
      count={base.documents}
      icon={<IconBook aria-hidden="true" />}
      key={base.id}
      label={base.name}
      onClick={() => openBase(base)}
      testId={`knowledge-base-${base.id}`}
    />
  );
  const addButton = (label: string) => (
    <button
      aria-label={label}
      className="grid size-5 place-items-center rounded text-(--text-muted) outline-none hover:bg-(--bg-hover) hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => setCreating(true)}
      type="button"
    >
      <IconPlus aria-hidden="true" className="size-3.5" />
    </button>
  );
  const rail =
    (bases.data && bases.data.length > 0) || bases.isError ? (
      <nav aria-label={t("Collections")} className="flex flex-col gap-0.5">
        {canCreateCompany ? (
          <>
            <KnowledgeRailHeading
              action={addButton(t("New company collection"))}
            >
              {t("Company collections")}
            </KnowledgeRailHeading>
            {company.map(railRow)}
          </>
        ) : null}
        <KnowledgeRailHeading action={addButton(t("New personal collection"))}>
          {t("Personal collections")}
        </KnowledgeRailHeading>
        {personal.map(railRow)}
      </nav>
    ) : null;

  return (
    <KnowledgeShell
      action={
        <div className="flex items-center gap-2">
          <Button
            aria-label={columnOpen ? t("New collection") : undefined}
            className={cn(columnOpen && "w-10 px-0")}
            onClick={() => setCreating(true)}
            size="sm"
            title={columnOpen ? t("New collection") : undefined}
            type="button"
            variant="outline"
          >
            <IconPlus aria-hidden="true" />
            <span className={cn(columnOpen ? "hidden" : "max-sm:hidden")}>
              {t("New collection")}
            </span>
          </Button>
          {!selectedId || canManage ? (
            <>
              <Button
                aria-label={t("Bring from Google Drive")}
                aria-pressed={driveOpen}
                className={cn(
                  columnOpen && "w-10 px-0",
                  driveOpen && "bg-(--bg-hover)",
                )}
                onClick={() => (selectedId ? openDrive() : setCreating(true))}
                size="sm"
                title={columnOpen ? t("Bring from Google Drive") : undefined}
                type="button"
                variant="outline"
              >
                <GoogleDriveMark />
                <span className={cn(columnOpen ? "hidden" : "max-md:hidden")}>
                  {t("Google Drive")}
                </span>
              </Button>
              <Button
                onClick={() =>
                  selectedId ? uploadRef.current?.click() : setCreating(true)
                }
                aria-label={t("Send documents")}
                size="sm"
                type="button"
              >
                {/* A phone keeps the search readable: the verb alone fits beside it. */}
                <span className="max-md:hidden">{t("Send documents")}</span>
                <span className="md:hidden">{t("Send")}</span>
              </Button>
            </>
          ) : null}
        </div>
      }
      detail={detail}
      detailActions={
        openDocument && !driveOpen ? (
          <KnowledgeDocumentMenu
            canManage={canManage}
            document={openDocument}
            onDelete={() => setDeletingDocument(openDocument)}
            onReprocess={reprocessOpen}
          />
        ) : null
      }
      detailBare
      detailTitle={
        driveOpen ? t("Bring from Google Drive") : openDocument?.title
      }
      detailTitleNode={
        driveOpen ? (
          <span className="flex min-w-0 items-center gap-2">
            <GoogleDriveMark />
            <span className="truncate font-medium text-(--text-strong) text-[14px]">
              {t("Bring from Google Drive")}
            </span>
          </span>
        ) : openDocument ? (
          <KnowledgeDocumentTitle document={openDocument} />
        ) : undefined
      }
      onCloseDetail={() => {
        setDriveOpen(false);
        setOpenDocument(null);
      }}
      rail={rail}
      section="documents"
      toolbar={
        <div className="flex min-w-0 items-center gap-2">
          <InputGroup className="h-8 w-60 shrink-0 border-border bg-card shadow-none max-md:w-auto max-md:min-w-0 max-md:flex-1">
            <InputGroupAddon>
              <IconSearch aria-hidden="true" className="size-4" />
            </InputGroupAddon>
            <InputGroupInput
              aria-label={t("Search the knowledge")}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("Search the knowledge")}
              value={search}
            />
            <InputGroupAddon align="inline-end" className="max-md:hidden">
              <kbd className="rounded border border-(--border-default) bg-(--bg-muted) px-1 font-mono text-[10px] text-(--text-faint)">
                /
              </kbd>
            </InputGroupAddon>
          </InputGroup>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <FilterChip
                  aria-pressed={agentFilter !== "all"}
                  className={cn(
                    "max-md:hidden",
                    agentFilter !== "all" &&
                      "border-(--border-strong) bg-(--bg-selected)",
                  )}
                  type="button"
                />
              }
            >
              <IconRobot aria-hidden="true" className="size-3.5" />
              <span>{selectedAgent ? selectedAgent.name : t("Agent")}</span>
              <IconChevronDown
                aria-hidden="true"
                className="size-3.5 opacity-70"
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-52 p-1">
              <DropdownMenuRadioGroup
                onValueChange={setAgentFilter}
                value={agentFilter}
              >
                <DropdownMenuRadioItem value="all">
                  {t("All agents")}
                </DropdownMenuRadioItem>
                {(agents.data ?? []).map((agent) => (
                  <DropdownMenuRadioItem key={agent.id} value={agent.id}>
                    {agent.name}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      }
    >
      {bases.isPending ? (
        <div className="flex flex-col gap-3 pt-2">
          <Skeleton className="h-6 w-64" />
          <Skeleton className="h-4 w-96" />
          <Skeleton className="mt-4 h-40 w-full" />
        </div>
      ) : bases.isError ? (
        // Figma 188:333815: the reason in the middle, with one way out.
        <div
          className="flex flex-col items-center px-6 pt-[90px] text-center"
          role="alert"
        >
          <span className="grid size-10 place-items-center rounded-full bg-(--bg-muted) text-(--text-muted)">
            <IconAlertTriangle aria-hidden="true" className="size-[18px]" />
          </span>
          <p className="mt-3 font-semibold text-(--text-strong) text-[15px]">
            {t("Couldn't load your collections")}
          </p>
          <p className="mt-1 max-w-md text-pretty text-(--text-muted) text-[13px]">
            {t(
              "Check the connection to your Turno. The collections are still stored.",
            )}
          </p>
          <Button
            className="mt-4"
            onClick={() => bases.refetch()}
            size="sm"
            type="button"
          >
            {t("Try again")}
          </Button>
        </div>
      ) : selectedId === null ? (
        <div className="flex flex-col items-center px-6 pt-20 text-center">
          <span className="grid size-10 place-items-center rounded-full bg-(--bg-muted) text-(--text-muted)">
            <IconBook aria-hidden="true" className="size-5" />
          </span>
          <p className="mt-3 font-semibold text-(--text-strong) text-sm">
            {t("No bases yet")}
          </p>
          <p className="mt-1 max-w-md text-pretty text-(--text-muted) text-[13px]">
            {t(
              "Gather the documents your agents should know: contracts, manuals, spreadsheets. They cite where each passage came from.",
            )}
          </p>
          <p className="mt-2 text-(--text-muted) text-xs">
            {t("A base is a folder. You can have as many as you like.")}
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Button onClick={() => setCreating(true)} size="sm" type="button">
              <IconPlus aria-hidden="true" />
              {t("New base")}
            </Button>
          </div>
        </div>
      ) : (
        <BaseDocuments
          baseId={selectedId}
          columnOpen={columnOpen}
          deletingDocument={deletingDocument}
          explicit={baseId !== undefined}
          notice={notice}
          onDeletingDocumentChange={(document) => {
            setDeletingDocument(document);
          }}
          onDocumentDeleted={(document) => {
            if (openDocument?.id === document.id) setOpenDocument(null);
          }}
          onNotice={setNotice}
          onOpenDocument={(document) => {
            setDriveOpen(false);
            setOpenDocument(document);
          }}
          onOpenDrive={openDrive}
          openDocumentId={openDocument?.id ?? null}
          search={search}
          uploadRef={uploadRef}
        />
      )}
      <NewBaseDialog
        canCreateCompany={canCreateCompany}
        onCreated={openBase}
        onOpenChange={setCreating}
        open={creating}
      />
    </KnowledgeShell>
  );
}

/** One collection: its header, the documents as a table and the drop area under them. */
function BaseDocuments({
  baseId,
  columnOpen,
  deletingDocument,
  explicit,
  notice,
  onDeletingDocumentChange: setDeletingDocument,
  onDocumentDeleted,
  onNotice: setNotice,
  onOpenDocument,
  onOpenDrive,
  openDocumentId,
  search,
  uploadRef,
}: {
  baseId: string;
  /** With a column open the table keeps Name, Size and Added (Figma 163:377445). */
  columnOpen: boolean;
  deletingDocument: KnowledgeDocument | null;
  /** Opened by its own address: a collection that is gone returns to the list (#559). */
  explicit: boolean;
  notice: string | null;
  onDeletingDocumentChange: (document: KnowledgeDocument | null) => void;
  onDocumentDeleted: (document: KnowledgeDocument) => void;
  onNotice: (notice: string | null) => void;
  onOpenDocument: (document: KnowledgeDocument) => void;
  onOpenDrive: () => void;
  openDocumentId: string | null;
  search: string;
  uploadRef: RefObject<HTMLInputElement | null>;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const base = useQuery(knowledgeBaseQueryOptions(baseId));
  const goneCode =
    base.error && typeof base.error === "object" && "code" in base.error
      ? String((base.error as { code: unknown }).code)
      : null;
  const gone = goneCode === "knowledge.base_not_found";
  useEffect(() => {
    if (gone && explicit)
      void navigate({ to: "/knowledge/documents", replace: true });
  }, [gone, explicit, navigate]);
  const documents = useInfiniteQuery({
    ...knowledgeDocumentsQueryOptions(baseId),
    enabled: base.isSuccess,
  });
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const removeDocument = useMutation(
    deleteKnowledgeDocumentMutationOptions(queryClient),
  );
  const reprocess = useMutation(
    reprocessKnowledgeDocumentMutationOptions(queryClient),
  );

  if (base.isPending)
    return (
      <div className="flex flex-col gap-3 pt-2">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="mt-4 h-40 w-full" />
      </div>
    );
  if (base.isError || !base.data)
    return (
      <div className="pt-6">
        <p className="text-destructive text-sm" role="alert">
          {knowledgeErrorText(goneCode, base.error?.message)}
        </p>
        <Button
          className="mt-3"
          onClick={() => base.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("Try again")}
        </Button>
      </div>
    );

  const data = base.data;
  const canManage = data.role === "owner" || data.role === "admin";
  const query = search.trim().toLocaleLowerCase();
  const all = documents.data ?? [];
  const shown = query
    ? all.filter((document) =>
        document.title.toLocaleLowerCase().includes(query),
      )
    : all;
  const hasMore = documents.hasNextPage === true;
  const errorOf = (reason: unknown) => {
    const code =
      typeof reason === "object" && reason !== null && "code" in reason
        ? String((reason as { code: unknown }).code)
        : null;
    setActionError(
      knowledgeErrorText(code, reason instanceof Error ? reason.message : null),
    );
  };
  const reprocessDocument = (document: KnowledgeDocument) => {
    setActionError(null);
    reprocess.mutate({ baseId, documentId: document.id }, { onError: errorOf });
  };
  const confirmDeleteDocument = () => {
    if (!deletingDocument || removeDocument.isPending) return;
    setActionError(null);
    removeDocument.mutate(
      { baseId, documentId: deletingDocument.id },
      {
        onSuccess: () => {
          onDocumentDeleted(deletingDocument);
          setDeletingDocument(null);
        },
        onError: errorOf,
      },
    );
  };
  const loadAll = async () => {
    while (documents.hasNextPage) await documents.fetchNextPage();
  };
  const head = "h-8 px-1.5 text-left font-normal text-(--text-muted) text-xs";
  const cell = "h-[30px] px-1.5 py-0 align-middle text-[12.5px]";

  return (
    <>
      <div className="flex h-9 items-center justify-between gap-3">
        <h2 className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-semibold text-(--text-strong) text-[13.5px]">
            {data.name}
          </span>
          <span className="shrink-0 text-(--text-muted) text-[12.5px] tabular-nums">
            {data.documents === 1
              ? t("1 document")
              : t("{{count}} documents", { count: data.documents })}
          </span>
        </h2>
        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden items-center gap-2 text-(--text-muted) text-xs tabular-nums lg:flex">
            <KnowledgeBaseStateChip base={data} />
            {t("{{used}} of {{limit}}", {
              used: formatKnowledgeBytes(data.bytes, i18n.language),
              limit: formatKnowledgeBytes(
                KNOWLEDGE_MAX_BASE_BYTES,
                i18n.language,
              ),
            })}
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={t("More actions for this base")}
                  size="icon-sm"
                  type="button"
                  variant="ghost"
                />
              }
            >
              <IconDots />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canManage ? (
                <DropdownMenuItem onClick={() => setRenameOpen(true)}>
                  <IconPencil />
                  {t("Rename")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onClick={() => setSearchOpen(true)}>
                <IconRefresh />
                {t("Change search")}
              </DropdownMenuItem>
              {canManage ? (
                <DropdownMenuItem
                  onClick={() => setDeleteOpen(true)}
                  variant="destructive"
                >
                  <IconTrash />
                  {t("Delete base")}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <WhoConsultsBand base={data} canManage={canManage} />
      {data.embedding?.status === "none" ? (
        <KnowledgeNote className="mt-2">
          <b>{t("Word search only.")}</b>{" "}
          {data.scope === "person" ? (
            <>
              {t(
                "This base does not have search by meaning because your OpenAI or Mistral account is not connected.",
              )}{" "}
              <Link className="underline underline-offset-2" to="/settings/ai">
                {t("Connect in Settings › AI")}
              </Link>
            </>
          ) : (
            <>
              {t(
                "This base does not have search by meaning because the company's account is not connected.",
              )}{" "}
              {canManage ? (
                <Link
                  className="underline underline-offset-2"
                  to="/admin/providers"
                >
                  {t("Open the company accounts")}
                </Link>
              ) : null}
            </>
          )}
        </KnowledgeNote>
      ) : null}
      {!canManage ? (
        <p className="mt-2 text-(--text-muted) text-[13px]">
          {t(
            "You can read this base. Only its owner or an administrator sends or deletes documents.",
          )}
        </p>
      ) : null}
      {notice ? (
        <p className="mt-2 text-sm text-success" role="status">
          {notice}
        </p>
      ) : null}
      {actionError ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {actionError}
        </p>
      ) : null}

      {documents.isPending ? (
        <div className="mt-3 flex flex-col gap-2">
          {[0, 1, 2].map((index) => (
            <Skeleton className="h-7 w-full" key={index} />
          ))}
        </div>
      ) : documents.isError ? (
        <div className="mt-4">
          <p className="text-destructive text-sm" role="alert">
            {knowledgeErrorText(null, documents.error?.message)}
          </p>
          <Button
            className="mt-2"
            onClick={() => documents.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Try again")}
          </Button>
        </div>
      ) : all.length > 0 ? (
        <>
          <table
            aria-label={t("Documents")}
            className="mt-1 w-full table-fixed border-collapse"
          >
            <thead>
              <tr className="border-border border-b">
                <th className={head} scope="col">
                  {t("Name")}
                </th>
                {columnOpen ? null : (
                  <>
                    <th
                      className={cn(head, "w-[150px] max-md:hidden")}
                      scope="col"
                    >
                      {t("Origin")}
                    </th>
                    <th
                      className={cn(head, "w-[80px] max-lg:hidden")}
                      scope="col"
                    >
                      {t("Pages")}
                    </th>
                  </>
                )}
                <th className={cn(head, "w-[90px] max-md:hidden")} scope="col">
                  {t("Size")}
                </th>
                <th className={cn(head, "w-[110px]")} scope="col">
                  {t("Added")}
                </th>
                <th className={cn(head, "w-9")} scope="col">
                  <span className="sr-only">{t("Actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((document) => {
                const failed = document.status === "failed";
                const openable = document.status === "ready";
                return (
                  <DocumentLine
                    canManage={canManage}
                    cell={cell}
                    compact={columnOpen}
                    document={document}
                    failed={failed}
                    key={document.id}
                    onDelete={() => setDeletingDocument(document)}
                    onOpen={
                      openable ? () => onOpenDocument(document) : undefined
                    }
                    onReprocess={() => reprocessDocument(document)}
                    selected={openDocumentId === document.id}
                  />
                );
              })}
            </tbody>
          </table>
          {query && shown.length === 0 ? (
            <p
              className="mt-4 text-center text-(--text-muted) text-sm"
              role="status"
            >
              {t("No document matches “{{search}}”.", {
                search: search.trim(),
              })}
            </p>
          ) : null}
          {hasMore ? (
            <Button
              className="mt-2 -ml-2"
              onClick={loadAll}
              size="sm"
              type="button"
              variant="link"
            >
              {t("See all {{count}}", { count: data.documents })}
            </Button>
          ) : null}
        </>
      ) : null}

      {canManage ? (
        <div className="mt-4">
          <UploadArea
            baseId={baseId}
            canManage={canManage}
            empty={
              all.length === 0 && !documents.isPending && !documents.isError
            }
            inputRef={uploadRef}
            onDrive={onOpenDrive}
            onUploaded={(document) =>
              setNotice(
                t("{{name}} entered the queue.", { name: document.title }),
              )
            }
          />
        </div>
      ) : all.length === 0 && !documents.isPending ? (
        <p className="mt-4 text-(--text-muted) text-sm">
          {t("No document in this collection yet.")}
        </p>
      ) : null}

      <RenameBaseDialog
        base={data}
        onOpenChange={setRenameOpen}
        open={renameOpen}
      />
      <SearchDialog
        base={data}
        onOpenChange={setSearchOpen}
        open={searchOpen}
      />
      <DeleteBaseDialog
        base={data}
        onDeleted={() => void navigate({ to: "/knowledge/documents" })}
        onOpenChange={setDeleteOpen}
        open={deleteOpen}
      />
      <Dialog
        onOpenChange={(open) => {
          if (!open) setDeletingDocument(null);
        }}
        open={deletingDocument !== null}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t("Delete “{{name}}”?", {
                name: deletingDocument?.title ?? "",
              })}
            </DialogTitle>
            <DialogDescription>
              {t(
                "This document and the search prepared from it go away. The original file on your computer or in Drive is not affected. This cannot be undone.",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            {deletingDocument ? (
              <p className="text-muted-foreground text-sm">
                {knowledgeDocumentKind(deletingDocument.mimeType)} ·{" "}
                {formatKnowledgeBytes(deletingDocument.sizeBytes, "pt-BR")}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              onClick={() => setDeletingDocument(null)}
              type="button"
              variant="outline"
            >
              {t("Keep document")}
            </Button>
            <Button
              disabled={removeDocument.isPending}
              onClick={confirmDeleteDocument}
              type="button"
              variant="destructive"
            >
              {t("Delete document")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** One document as the Figma row: tag, name and state, origin, pages, size, date and its menu. */
function DocumentLine({
  canManage,
  cell,
  compact,
  document,
  failed,
  onDelete,
  onOpen,
  onReprocess,
  selected,
}: {
  canManage: boolean;
  cell: string;
  compact: boolean;
  document: KnowledgeDocument;
  failed: boolean;
  onDelete: () => void;
  onOpen?: () => void;
  onReprocess: () => void;
  selected: boolean;
}) {
  const { t, i18n } = useTranslation();
  const drive = document.sourceType === "google_drive";
  return (
    <tr
      aria-selected={selected}
      className={cn(
        "border-border border-b transition-colors hover:bg-(--bg-hover)",
        selected && "bg-(--bg-hover)",
      )}
      data-testid="knowledge-document-row"
    >
      <td className={cn(cell, failed && "h-auto py-1.5")}>
        <span className="flex min-w-0 items-center gap-2">
          <KindTag
            className="h-[18px] w-10 px-0 text-[9.5px]"
            mimeType={document.mimeType}
          />
          {onOpen ? (
            <button
              className="min-w-0 truncate text-left text-(--text-strong) text-[13px] outline-none hover:underline focus-visible:underline"
              onClick={onOpen}
              type="button"
            >
              {document.title}
            </button>
          ) : (
            <span className="min-w-0 truncate text-(--text-strong) text-[13px]">
              {document.title}
            </span>
          )}
          {document.status === "ready" ? null : (
            <span className="shrink-0">
              <KnowledgeDocumentStateChip status={document.status} />
            </span>
          )}
        </span>
        {failed ? (
          <span className="mt-1 block pl-12">
            <span className="block text-destructive text-xs">
              {knowledgeErrorText(document.errorCode, document.errorMessage)}
            </span>
            {canManage ? (
              <button
                className="mt-1 inline-flex items-center gap-1 text-xs underline underline-offset-2 hover:text-(--text-strong)"
                onClick={onReprocess}
                type="button"
              >
                <IconRefresh aria-hidden="true" className="size-3.5" />
                {t("Try this document again")}
              </button>
            ) : null}
          </span>
        ) : null}
      </td>
      {compact ? null : (
        <>
          <td className={cn(cell, "text-(--text-default) max-md:hidden")}>
            <span className="flex min-w-0 items-center gap-1.5">
              {drive ? <GoogleDriveMark /> : null}
              <span className="truncate">
                {drive
                  ? "Google Drive"
                  : t("Uploaded", { context: "document" })}
              </span>
            </span>
          </td>
          <td
            className={cn(
              cell,
              "text-(--text-muted) tabular-nums max-lg:hidden",
            )}
          >
            {document.pageCount ?? "—"}
          </td>
        </>
      )}
      <td
        className={cn(cell, "text-(--text-muted) tabular-nums max-md:hidden")}
      >
        {formatKnowledgeBytes(document.sizeBytes, i18n.language)}
      </td>
      <td className={cn(cell, "truncate text-(--text-muted) tabular-nums")}>
        {shortWhen(document.createdAt)}
      </td>
      <td className={cell}>
        {canManage ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={t("More options for {{name}}", {
                    name: document.title,
                  })}
                  className="size-7"
                  size="icon-sm"
                  type="button"
                  variant="ghost"
                />
              }
            >
              <IconDots />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {document.sourceUrl ? (
                <DropdownMenuItem
                  render={
                    <a
                      href={document.sourceUrl}
                      rel="noreferrer noopener"
                      target="_blank"
                    />
                  }
                >
                  <GoogleDriveMark />
                  {t("Open in Google Drive")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onClick={onReprocess}>
                <IconRefresh />
                {t("Prepare again")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onDelete} variant="destructive">
                <IconTrash />
                {t("Delete document")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </td>
    </tr>
  );
}
