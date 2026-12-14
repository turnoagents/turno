import {
  IconCheck,
  IconDownload,
  IconFile,
  IconFolder,
  IconMessageCircle,
  IconPlus,
  IconSearch,
} from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import i18n from "@/i18n";
import { moveLibraryFileMutationOptions } from "@/lib/library/mutations";
import type { LibraryFile, LibraryFolder } from "@/lib/library/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/** How long a move can be taken back, from the toast or with ⌘Z (Figma 157:337509). */
const UNDO_MS = 6000;

type Undo = { run: () => void; until: number; toastId: string };
let lastUndo: Undo | null = null;

function editableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

/**
 * Moving a file, with the way back (Figma 157:337509): the server moves it, a toast says where to,
 * and "Undo" (or ⌘Z while the toast is up) puts it back where it was. No "Are you sure?": the move
 * is reversible, so it happens at once.
 */
export function useLibraryFileMove() {
  const { t } = useTranslation();
  const move = useMutation(moveLibraryFileMutationOptions(queryClient));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "z" || event.shiftKey) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      if (editableTarget(event.target)) return;
      const undo = lastUndo;
      if (!undo || Date.now() > undo.until) return;
      event.preventDefault();
      lastUndo = null;
      toast.close(undo.toastId);
      undo.run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const moveTo = (
    file: LibraryFile,
    folder: { id: string; name: string } | null,
  ) => {
    const previous = file.folder;
    if ((previous?.id ?? null) === (folder?.id ?? null)) return;
    const fail = (error: Error) =>
      toast.add({ title: error.message, type: "error" });
    move.mutate(
      { id: file.id, folderId: folder?.id ?? null },
      {
        onError: fail,
        onSuccess: () => {
          const back = () =>
            move.mutate(
              { id: file.id, folderId: previous?.id ?? null },
              { onError: fail },
            );
          const toastId = toast.add({
            title: folder
              ? t("“{{name}}” moved to {{folder}}", {
                  name: file.name,
                  folder: folder.name,
                })
              : t("“{{name}}” moved out of folders", { name: file.name }),
            timeout: UNDO_MS,
            actionProps: {
              children: (
                <>
                  {t("Undo")}
                  <kbd className="ml-1.5 rounded border border-current/30 px-1 font-sans text-[11px] opacity-70">
                    ⌘Z
                  </kbd>
                </>
              ),
              onClick: () => {
                lastUndo = null;
                back();
              },
            },
          });
          lastUndo = { run: back, until: Date.now() + UNDO_MS, toastId };
        },
      },
    );
  };

  return { moveTo, pending: move.isPending };
}

/** The folders as the rail draws them: each parent followed by its children, one level deeper. */
export function folderTree(
  folders: readonly LibraryFolder[],
): { folder: LibraryFolder; depth: number }[] {
  const out: { folder: LibraryFolder; depth: number }[] = [];
  const visit = (parentId: string | null, depth: number) => {
    for (const folder of folders) {
      if (folder.parentId !== parentId) continue;
      out.push({ folder, depth });
      if (depth < 8) visit(folder.id, depth + 1);
    }
  };
  visit(null, 0);
  return out;
}

/**
 * Where a file can go (Figma 157:338759): a search, "Out of folders" with the folders under it, a
 * check on where the file is now, and "New folder…" at the foot. Drawn inside the card's submenu
 * and under the open file's "Move" button alike.
 */
function MoveMenuList({
  file,
  folders,
  onMove,
  onNewFolder,
}: {
  file: LibraryFile;
  folders: readonly LibraryFolder[];
  onMove: (folder: { id: string; name: string } | null) => void;
  onNewFolder: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const tree = useMemo(() => folderTree(folders), [folders]);
  const needle = query.trim().toLocaleLowerCase(i18n.language);
  const shown = needle
    ? tree.filter(({ folder }) =>
        folder.name.toLocaleLowerCase(i18n.language).includes(needle),
      )
    : tree;
  const current = file.folder?.id ?? null;
  return (
    <>
      <div className="relative mb-1">
        <IconSearch
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <input
          aria-label={t("Search folders")}
          className="h-8 w-full rounded-md border border-border bg-transparent pr-2 pl-8 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // The menu would take letters as typeahead; the field keeps them.
            if (event.key !== "Escape" && event.key !== "ArrowDown")
              event.stopPropagation();
          }}
          placeholder={t("Search folders")}
          value={query}
        />
      </div>
      {needle ? null : (
        <DropdownMenuItem onClick={() => onMove(null)}>
          <IconFolder aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{t("Out of folders")}</span>
          {current === null ? (
            <IconCheck aria-label={t("Here now")} className="size-4" />
          ) : null}
        </DropdownMenuItem>
      )}
      <div className="max-h-64 overflow-y-auto">
        {shown.map(({ folder, depth }) => (
          <DropdownMenuItem
            key={folder.id}
            onClick={() => onMove({ id: folder.id, name: folder.name })}
          >
            {depth > 0 && !needle ? (
              <span
                aria-hidden="true"
                className="-mr-1.5 shrink-0"
                style={{ width: depth * 20 }}
              />
            ) : null}
            <IconFolder aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{folder.name}</span>
            {current === folder.id ? (
              <IconCheck aria-label={t("Here now")} className="size-4" />
            ) : null}
          </DropdownMenuItem>
        ))}
        {needle && shown.length === 0 ? (
          <p className="px-2 py-1.5 text-muted-foreground text-sm">
            {t("No folder with that name.")}
          </p>
        ) : null}
      </div>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={onNewFolder}>
        <IconPlus aria-hidden="true" />
        {t("New folder…")}
      </DropdownMenuItem>
    </>
  );
}

type MoveProps = {
  file: LibraryFile;
  folders: readonly LibraryFolder[];
  onMove: (folder: { id: string; name: string } | null) => void;
  onNewFolder: () => void;
};

function MoveSubmenu(props: MoveProps) {
  const { t } = useTranslation();
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <IconFolder aria-hidden="true" />
        {t("Move to folder…")}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-60 p-1">
        <MoveMenuList {...props} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** The open file's "Move" (Figma 160:370922) and the phone's "Move to folder" (157:345831). */
export function MoveMenuButton({
  trigger,
  ...props
}: MoveProps & { trigger: ReactElement }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={trigger} />
      <DropdownMenuContent align="end" className="w-60 p-1">
        <MoveMenuList {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * One file's menu (Figma 157:337509), the same on the card, the list row and the open file:
 * Open, Download, Move to folder…, Open source conversation.
 */
export function LibraryFileMenuItems({
  file,
  folders,
  onMove,
  onNewFolder,
  onOpen,
}: {
  file: LibraryFile;
  folders: readonly LibraryFolder[];
  onMove: (folder: { id: string; name: string } | null) => void;
  onNewFolder: () => void;
  /** Absent where the file is already open. */
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const conversationId = file.conversation?.id ?? file.conversations[0]?.id;
  return (
    <>
      {onOpen ? (
        <DropdownMenuItem onClick={onOpen}>
          <IconFile aria-hidden="true" />
          {t("Open")}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem
        render={(props) => (
          <a {...props} download={file.name} href={file.downloadUrl} />
        )}
      >
        <IconDownload aria-hidden="true" />
        {t("Download")}
      </DropdownMenuItem>
      <MoveSubmenu
        file={file}
        folders={folders}
        onMove={onMove}
        onNewFolder={onNewFolder}
      />
      {conversationId ? (
        <DropdownMenuItem
          render={(props) => (
            <Link
              {...props}
              params={{ channelId: conversationId }}
              to="/channel/$channelId"
            />
          )}
        >
          <IconMessageCircle aria-hidden="true" />
          {t("Open source conversation")}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

/**
 * When a file came in, as the list and the open file say it (Figma 157:334940): "Today, 14:02",
 * "Yesterday, 18:40", then the day ("2 Dec").
 */
export function receivedLabel(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  const language = i18n.language || undefined;
  const time = new Intl.DateTimeFormat(language, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
  const day = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days === 0) return i18n.t("Today, {{time}}", { time });
  if (days === 1) return i18n.t("Yesterday, {{time}}", { time });
  return new Intl.DateTimeFormat(language, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

function extensionOf(name: string): string {
  const last = name.split(/[\\/]/).at(-1) ?? name;
  const dot = last.lastIndexOf(".");
  return dot > 0 && dot < last.length - 1
    ? last.slice(dot + 1).toUpperCase()
    : "";
}

export function badgeOf(file: LibraryFile): string {
  return extensionOf(file.name) || file.kind.toUpperCase();
}

const NEUTRAL_TONE = "bg-(--bg-muted) text-muted-foreground";

/** The tag's tint by type, as the board draws them: red PDF, blue picture and text, green sheet. */
export function badgeTone(badge: string): string {
  if (badge === "PDF")
    return "bg-[#fdecea] text-[#b42318] dark:bg-[#3a1d1b] dark:text-[#f3a59c]";
  if (["XLSX", "XLS", "CSV", "ODS", "NUMBERS"].includes(badge))
    return "bg-[#e7f6ec] text-[#1e7a46] dark:bg-[#17301f] dark:text-[#8fd6a8]";
  if (
    [
      "PNG",
      "JPG",
      "JPEG",
      "GIF",
      "WEBP",
      "SVG",
      "HEIC",
      "DOCX",
      "DOC",
    ].includes(badge)
  )
    return "bg-[#e8f1fd] text-[#2563c9] dark:bg-[#172a45] dark:text-[#9cc1f5]";
  return NEUTRAL_TONE;
}

/** The type tag drawn on the card, the list row and the open file's header. */
export function FileTypeTag({
  badge,
  className,
  tone,
}: {
  badge: string;
  className?: string;
  tone: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-[4px] px-1.5 py-px font-semibold text-[10px] leading-[14px] tracking-[0.3px]",
        tone,
        className,
      )}
      data-tone={tone === NEUTRAL_TONE ? "neutral" : undefined}
    >
      {badge}
    </span>
  );
}
