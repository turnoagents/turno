import {
  IconArrowBackUp,
  IconArrowForwardUp,
  IconBold,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconItalic,
  IconLayoutNavbar,
  IconLink,
  IconList,
  IconListNumbers,
  IconMessageCircle,
  IconMessageQuestion,
  IconPencil,
  IconPhoto,
  IconSearch,
  IconSeparatorHorizontal,
  IconStrikethrough,
  IconTable,
  IconUnderline,
  IconX,
} from "@tabler/icons-react";

import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import Highlight from "@tiptap/extension-highlight";
import Image from "@tiptap/extension-image";
import {
  Table,
  TableCell,
  TableHeader,
  TableRow,
} from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyle } from "@tiptap/extension-text-style";
import { EditorContent, Node, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  findDocMatches,
  replaceAllDocMatches,
  replaceDocMatch,
} from "@/lib/office/doc-find-replace";
import {
  blocksFromPlainText,
  type OfficeCollabPresence,
  type OfficeComment,
  type OfficeDiffEntry,
  type OfficeDocumentSnapshot,
} from "@/lib/office/view";
import type { OfficeYjsProvider } from "@/lib/office/yjs-provider";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

export interface TiptapDocEditorProps {
  snapshot: OfficeDocumentSnapshot;
  provider: OfficeYjsProvider | null;
  currentUserName?: string;
  currentUserColor?: string;
  readOnly: boolean;
  comments: OfficeComment[];
  presence: OfficeCollabPresence[];
  /** This peer may write the first body of a still-empty shared document. */
  seed?: boolean;
  /** The live room state has arrived. */
  synced?: boolean;
  showDiffs?: boolean;
  diffs?: OfficeDiffEntry[];
  diffMeta?: {
    versionNumber: number;
    actorName: string;
    createdAt: string;
  } | null;
  /** Shown under the toolbar while the last version's changes are on. */
  changesBanner?: ReactNode;
  onChange: (
    next: OfficeDocumentSnapshot,
    summary: string,
    diffs: OfficeDiffEntry[],
  ) => void;
  onAddComment?: (body: string, anchorQuote: string) => void;
  onResolveComment?: (commentId: string, resolved: boolean) => void;
  onAskAgent?: (selectedText: string) => void;
  onTargetedEdit?: (selectedText: string) => void;
}

const PageBreak = Node.create({
  name: "pageBreak",
  priority: 1000,
  group: "block",
  atom: true,
  selectable: true,
  parseHTML() {
    return [{ tag: 'hr[data-page-break="true"]' }];
  },
  renderHTML() {
    return ["hr", { "data-page-break": "true", class: "turno-page-break" }];
  },
});

/**
 * Collaborative Word document editor built on Tiptap 3 (MIT) + Yjs (`@tiptap/extension-collaboration`,
 * `@tiptap/extension-collaboration-caret`).
 *
 * - Loaded strictly via dynamic `import()` in its own Vite chunk.
 * - Parses `.docx` HTML strictly through Tiptap's ProseMirror schema (never `innerHTML` /
 *   `dangerouslySetInnerHTML`).
 * - Syncs concurrent edits & live carets/names through the existing `/api/office/:id/ws` Yjs room.
 * - Listens to `doc_meta` Yjs map so agent `doc_edit` tool calls appear live without reloading.
 */
export default function TiptapDocEditor({
  snapshot,
  provider,
  currentUserName = "Você",
  currentUserColor = "#0284C7",
  readOnly,
  comments,
  presence: _presence,
  seed = false,
  synced = false,
  showDiffs = false,
  changesBanner,
  diffs = [],
  diffMeta = null,
  onChange,
  onAddComment,
  onResolveComment,
  onAskAgent,
  onTargetedEdit,
}: TiptapDocEditorProps) {
  const { t } = useTranslation();
  const [commentDraft, setCommentDraft] = useState("");
  const [commentsOpen, setCommentsOpen] = useState(comments.length > 0);
  const [selectedQuote, setSelectedQuote] = useState("");
  const pageRef = useRef<HTMLDivElement | null>(null);
  const [askChip, setAskChip] = useState<{ top: number; left: number } | null>(
    null,
  );
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [docRev, setDocRev] = useState(0);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const [headerFooterOpen, setHeaderFooterOpen] = useState(
    Boolean(
      snapshot.headerText || snapshot.footerText || snapshot.showPageNumber,
    ),
  );
  const [headerText, setHeaderText] = useState(snapshot.headerText ?? "");
  const [footerText, setFooterText] = useState(snapshot.footerText ?? "");
  const [showPageNumber, setShowPageNumber] = useState(
    Boolean(snapshot.showPageNumber),
  );
  const seededRef = useRef(false);
  const lastAgentTsRef = useRef<number>(0);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const activeComments = comments.filter((c) => !c.resolved);

  const extensions = [
    StarterKit.configure({
      // Yjs Collaboration provides its own undo/redo history when active.
      undoRedo: provider ? false : undefined,
    }),
    PageBreak,
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    Highlight,
    TextStyle,
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    Image,
    ...(provider
      ? [
          Collaboration.configure({
            document: provider.doc,
            field: "default",
          }),
          CollaborationCaret.configure({
            provider,
            user: {
              name: currentUserName,
              color: currentUserColor,
            },
            render(user: Record<string, unknown>) {
              const caret = document.createElement("span");
              caret.className = "turno-collab-caret";
              const color =
                typeof user.color === "string" ? user.color : "#0284C7";
              caret.style.borderColor = color;

              const label = document.createElement("span");
              label.className = "turno-collab-caret-label";
              label.style.backgroundColor = color;
              label.textContent =
                typeof user.name === "string" ? user.name : "Peer";

              caret.appendChild(label);
              return caret;
            },
          }),
        ]
      : []),
  ];

  const editor = useEditor(
    {
      extensions,
      editable: !readOnly,
      content: provider ? undefined : snapshot.html || "<p></p>",
      editorProps: {
        attributes: {
          "aria-label": t("Document content"),
          "data-slot": "office-doc-content",
          class: cn(
            "min-h-[420px] w-full text-[13px] leading-5 text-(--text-default) outline-none [&_a]:text-primary [&_a]:underline",
            "[&_h1]:mb-2.5 [&_h1]:font-bold [&_h1]:text-[22px] [&_h1]:leading-7 [&_h1]:text-(--text-strong)",
            "[&_h2]:mt-1 [&_h2]:mb-2.5 [&_h2]:font-semibold [&_h2]:text-[15px] [&_h2]:leading-[22px] [&_h2]:text-(--text-strong)",
            "[&_h3]:mb-2 [&_h3]:font-semibold [&_h3]:text-[14px] [&_h3]:leading-5 [&_h3]:text-(--text-strong)",
            "[&_p]:mb-2.5",
            "[&_ul]:mb-2.5 [&_ul]:list-disc [&_ul]:pl-5",
            "[&_ol]:mb-2.5 [&_ol]:list-decimal [&_ol]:pl-5",
            "[&_li]:mb-0.5 [&_li_p]:mb-0",
            "[&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
            "[&_table]:my-4 [&_table]:w-full [&_table]:border-collapse",
            "[&_th]:border [&_th]:border-border [&_th]:bg-muted/50 [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold",
            "[&_td]:border [&_td]:border-border [&_td]:px-2.5 [&_td]:py-1.5",
          ),
        },
      },
      onSelectionUpdate({ editor: ed }) {
        const { from, to } = ed.state.selection;
        const page = pageRef.current;
        if (to > from) {
          const text = ed.state.doc.textBetween(from, to, " ").trim();
          if (text) setSelectedQuote(text);
          if (text && page) {
            const end = ed.view.coordsAtPos(to);
            const box = page.getBoundingClientRect();
            setAskChip({
              top: end.bottom - box.top + 8,
              left: Math.max(
                0,
                Math.min(end.left - box.left - 24, box.width - 200),
              ),
            });
            return;
          }
        }
        setAskChip(null);
      },
      onUpdate({ editor: ed, transaction }) {
        // Only persist local human edits; remote Yjs syncs arrive with `y-sync$` meta.
        if (transaction.getMeta("y-sync$")) return;
        const html = ed.getHTML();
        const plain = ed.getText({ blockSeparator: "\n\n" });
        const prev = snapshotRef.current;
        const blocks = blocksFromPlainText(plain, prev.blocks);
        const words = plain.trim() ? plain.trim().split(/\s+/).length : 0;
        onChange(
          {
            ...prev,
            kind: "docx",
            html,
            plainText: plain,
            blocks,
            wordCount: words,
          },
          "Texto atualizado",
          [
            {
              location: "documento",
              before: (prev.plainText ?? "").slice(0, 120),
              after: plain.slice(0, 120),
            },
          ],
        );
      },
    },
    [provider],
  );

  // Sync editable state dynamically if permissions change.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(!readOnly);
  }, [editor, readOnly]);

  // Seed initial .docx HTML through Tiptap's schema parser if Yjs fragment is still empty.
  useEffect(() => {
    if (!editor || editor.isDestroyed || seededRef.current) return;
    if (provider) {
      // Only after the room answered, and only the one peer it chose: two
      // people opening a new file at once must not both write its body.
      if (!synced) return;
      const fragment = provider.doc.getXmlFragment("default");
      if (seed && fragment.length === 0 && snapshot.html) {
        editor.commands.setContent(snapshot.html, { emitUpdate: false });
      }
    } else if (snapshot.html && editor.isEmpty) {
      editor.commands.setContent(snapshot.html, { emitUpdate: false });
    }
    seededRef.current = true;
  }, [editor, provider, seed, synced, snapshot.html]);

  // Live agent co-editing: listen to `doc_meta` written by `doc_edit` through the same Yjs room.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !provider) return;
    const meta = provider.doc.getMap<unknown>("doc_meta");
    const onMetaChange = () => {
      const html = meta.get("html");
      const ts = Number(meta.get("ts") ?? 0);
      if (
        typeof html === "string" &&
        html.length > 0 &&
        ts > lastAgentTsRef.current
      ) {
        lastAgentTsRef.current = ts;
        if (!editor.isDestroyed && editor.getHTML() !== html) {
          editor.commands.setContent(html, { emitUpdate: false });
        }
      }
    };
    meta.observe(onMetaChange);
    return () => {
      meta.unobserve(onMetaChange);
    };
  }, [editor, provider]);

  useEffect(() => {
    setHeaderText(snapshot.headerText ?? "");
    setFooterText(snapshot.footerText ?? "");
    setShowPageNumber(Boolean(snapshot.showPageNumber));
  }, [snapshot.headerText, snapshot.footerText, snapshot.showPageNumber]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const onTx = () => setDocRev((n) => n + 1);
    editor.on("update", onTx);
    return () => {
      editor.off("update", onTx);
    };
  }, [editor]);

  const matches = useMemo(() => {
    void docRev;
    if (!editor || editor.isDestroyed || !findQuery) return [];
    return findDocMatches(editor, findQuery);
  }, [editor, findQuery, docRev]);

  const safeMatchIdx =
    matches.length === 0 ? 0 : activeMatchIdx % matches.length;

  const jumpToMatch = (idx: number) => {
    if (!editor || matches.length === 0) return;
    const normalized =
      ((idx % matches.length) + matches.length) % matches.length;
    setActiveMatchIdx(normalized);
    const m = matches[normalized];
    if (m) {
      editor.chain().focus().setTextSelection({ from: m.from, to: m.to }).run();
    }
  };

  const handleReplaceOne = () => {
    if (!editor || readOnly || matches.length === 0) return;
    const m = matches[safeMatchIdx];
    if (!m) return;
    replaceDocMatch(editor, m, replaceQuery);
    setDocRev((n) => n + 1);
  };

  const handleReplaceAll = () => {
    if (!editor || readOnly || !findQuery) return;
    replaceAllDocMatches(editor, findQuery, replaceQuery);
    setDocRev((n) => n + 1);
    setActiveMatchIdx(0);
  };

  const persistHeaderFooter = (
    nextHeader: string,
    nextFooter: string,
    nextShowPageNum: boolean,
  ) => {
    if (readOnly) return;
    const prev = snapshotRef.current;
    onChange(
      {
        ...prev,
        kind: "docx",
        headerText: nextHeader || undefined,
        footerText: nextFooter || undefined,
        showPageNumber: nextShowPageNum || undefined,
      },
      t("Header and footer updated"),
      [],
    );
  };

  const plainText = editor?.getText() ?? snapshot.plainText ?? "";
  const headingLevel = ([1, 2, 3] as const).find((level) =>
    editor?.isActive("heading", { level }),
  );
  const paragraphStyleLabel = headingLevel
    ? t("Heading {{level}}", { level: headingLevel })
    : t("office.doc.styleNormalShort", "Normal");

  const submitComment = () => {
    const trimmed = commentDraft.trim();
    if (!trimmed || !onAddComment) return;
    onAddComment(trimmed, selectedQuote || plainText.slice(0, 60));
    setCommentDraft("");
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === "f" || e.key === "h")) {
        e.preventDefault();
        setFindOpen(true);
        setTimeout(() => findInputRef.current?.focus(), 0);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-muted/40"
      data-slot="office-doc-editor"
      style={
        {
          "--turno-page-break-label": JSON.stringify(t("Page break")),
        } as CSSProperties
      }
    >
      {/* Scoped collaboration caret styling using Turno tokens */}
      <style>{`
        .turno-collab-caret {
          position: relative;
          border-left: 2px solid currentColor;
          margin-left: -1px;
          margin-right: -1px;
          pointer-events: none;
          word-break: normal;
        }
        .turno-collab-caret-label {
          position: absolute;
          top: -1.4em;
          left: -1px;
          font-size: 11px;
          font-weight: 600;
          line-height: 1;
          white-space: nowrap;
          color: #ffffff;
          padding: 2px 5px;
          border-radius: 4px 4px 4px 0;
          user-select: none;
          pointer-events: none;
        }
        .turno-page-break {
          border: 0;
          border-top: 2px dashed var(--border);
          margin: 24px 0;
          position: relative;
          overflow: visible;
        }
        .turno-page-break::after {
          content: var(--turno-page-break-label, "Page break");
          position: absolute;
          top: -9px;
          left: 50%;
          transform: translateX(-50%);
          background: var(--bg-canvas, #fff);
          color: var(--text-muted, #888);
          font-size: 10px;
          padding: 0 8px;
        }
      `}</style>

      {/* Formatting toolbar (Figma "Barra de formatação" Onda 2: h40, p 0/8, gap 2, 26px buttons — all 15 controls fit in 558px) */}
      <div
        className="flex h-10 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-card px-2"
        data-slot="office-doc-toolbar"
      >
        <ToolbarBtn
          disabled={readOnly || !editor}
          icon={<IconArrowBackUp aria-hidden="true" className="size-4" />}
          label={t("Undo")}
          onClick={() => editor?.chain().focus().undo().run()}
        />
        <ToolbarBtn
          disabled={readOnly || !editor}
          icon={<IconArrowForwardUp aria-hidden="true" className="size-4" />}
          label={t("Redo")}
          onClick={() => editor?.chain().focus().redo().run()}
        />
        <ToolbarSep />
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={readOnly || !editor}
            render={
              <button
                className="flex h-[26px] shrink-0 items-center gap-1 rounded-md pr-1 pl-1.5 font-medium text-[12px] text-foreground hover:bg-muted disabled:opacity-40"
                type="button"
              />
            }
          >
            {paragraphStyleLabel}
            <IconChevronDown
              aria-hidden="true"
              className="size-3.5 text-muted-foreground"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              onClick={() => editor?.chain().focus().setParagraph().run()}
            >
              {t("Normal text")}
            </DropdownMenuItem>
            {([1, 2, 3] as const).map((level) => (
              <DropdownMenuItem
                key={level}
                onClick={() =>
                  editor?.chain().focus().toggleHeading({ level }).run()
                }
              >
                {t("Heading {{level}}", { level })}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <ToolbarSep />
        <ToolbarBtn
          active={editor?.isActive("bold")}
          disabled={readOnly || !editor}
          icon={<IconBold aria-hidden="true" className="size-4" />}
          label={t("Bold")}
          onClick={() => editor?.chain().focus().toggleBold().run()}
        />
        <ToolbarBtn
          active={editor?.isActive("italic")}
          disabled={readOnly || !editor}
          icon={<IconItalic aria-hidden="true" className="size-4" />}
          label={t("Italic")}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        />
        <ToolbarBtn
          active={editor?.isActive("underline")}
          disabled={readOnly || !editor}
          icon={<IconUnderline aria-hidden="true" className="size-4" />}
          label={t("Underline")}
          onClick={() => editor?.chain().focus().toggleUnderline().run()}
        />
        <ToolbarBtn
          active={editor?.isActive("strike")}
          disabled={readOnly || !editor}
          icon={<IconStrikethrough aria-hidden="true" className="size-4" />}
          label={t("Strikethrough")}
          onClick={() => editor?.chain().focus().toggleStrike().run()}
        />
        <ToolbarSep />
        <ToolbarBtn
          active={editor?.isActive("bulletList")}
          disabled={readOnly || !editor}
          icon={<IconList aria-hidden="true" className="size-4" />}
          label={t("Bullet list")}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
        />
        <ToolbarBtn
          active={editor?.isActive("orderedList")}
          disabled={readOnly || !editor}
          icon={<IconListNumbers aria-hidden="true" className="size-4" />}
          label={t("Numbered list")}
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
        />
        <ToolbarSep />
        <ToolbarBtn
          active={editor?.isActive("link")}
          disabled={readOnly || !editor}
          icon={<IconLink aria-hidden="true" className="size-4" />}
          label={t("Link")}
          onClick={() => {
            if (!editor) return;
            if (editor.isActive("link")) {
              editor.chain().focus().unsetLink().run();
              return;
            }
            const href = window.prompt(t("Link address"))?.trim();
            if (href && /^(https?:|mailto:)/i.test(href)) {
              editor.chain().focus().setLink({ href }).run();
            }
          }}
        />
        <ToolbarBtn
          disabled={readOnly || !editor}
          icon={<IconPhoto aria-hidden="true" className="size-4" />}
          label={t("Image")}
          onClick={() => {
            const src = window.prompt(t("Image address"))?.trim();
            if (src && /^https:/i.test(src)) {
              editor?.chain().focus().setImage({ src }).run();
            }
          }}
        />
        <ToolbarBtn
          disabled={readOnly || !editor}
          icon={<IconTable aria-hidden="true" className="size-4" />}
          label={t("Insert table")}
          onClick={() =>
            editor
              ?.chain()
              .focus()
              .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
              .run()
          }
        />
        <ToolbarSep />
        <ToolbarBtn
          disabled={readOnly || !editor}
          icon={
            <IconSeparatorHorizontal aria-hidden="true" className="size-4" />
          }
          label={t("Page break")}
          onClick={() =>
            editor?.chain().focus().insertContent({ type: "pageBreak" }).run()
          }
        />
        <ToolbarBtn
          active={headerFooterOpen}
          disabled={readOnly}
          icon={<IconLayoutNavbar aria-hidden="true" className="size-4" />}
          label={t("Header & footer")}
          onClick={() => setHeaderFooterOpen((v) => !v)}
        />
        <ToolbarBtn
          active={findOpen}
          icon={<IconSearch aria-hidden="true" className="size-4" />}
          label={t("Find & replace")}
          onClick={() => {
            setFindOpen((v) => {
              const next = !v;
              if (next) setTimeout(() => findInputRef.current?.focus(), 0);
              return next;
            });
          }}
        />
        <ToolbarSep />
        <ToolbarBtn
          active={commentsOpen}
          icon={<IconMessageCircle aria-hidden="true" className="size-4" />}
          label={
            activeComments.length > 0
              ? t("Comments ({{count}})", { count: activeComments.length })
              : t("Comments")
          }
          onClick={() => setCommentsOpen((v) => !v)}
        />
      </div>
      {findOpen ? (
        <div
          className="flex flex-col gap-1.5 border-border border-b bg-card px-3 py-2 text-xs"
          data-slot="office-doc-find-replace-bar"
        >
          <div className="flex items-center gap-1.5">
            <input
              aria-label={t("Find")}
              className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-ring"
              onChange={(e) => {
                setFindQuery(e.target.value);
                setActiveMatchIdx(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  jumpToMatch(e.shiftKey ? safeMatchIdx - 1 : safeMatchIdx + 1);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setFindOpen(false);
                }
              }}
              placeholder={t("Find…")}
              ref={findInputRef}
              type="text"
              value={findQuery}
            />
            <span
              className="min-w-[40px] shrink-0 text-center text-[11px] text-muted-foreground tabular-nums"
              data-slot="office-doc-find-count"
            >
              {matches.length > 0
                ? `${safeMatchIdx + 1} / ${matches.length}`
                : "0"}
            </span>
            <button
              aria-label={t("Previous match")}
              className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-muted disabled:opacity-40"
              disabled={matches.length === 0}
              onClick={() => jumpToMatch(safeMatchIdx - 1)}
              type="button"
            >
              <IconChevronUp aria-hidden="true" className="size-3.5" />
            </button>
            <button
              aria-label={t("Next match")}
              className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-muted disabled:opacity-40"
              disabled={matches.length === 0}
              onClick={() => jumpToMatch(safeMatchIdx + 1)}
              type="button"
            >
              <IconChevronDown aria-hidden="true" className="size-3.5" />
            </button>
            <button
              aria-label={t("Close find and replace")}
              className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => setFindOpen(false)}
              type="button"
            >
              <IconX aria-hidden="true" className="size-3.5" />
            </button>
          </div>
          {!readOnly ? (
            <div className="flex items-center gap-1.5">
              <input
                aria-label={t("Replace with")}
                className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-ring"
                onChange={(e) => setReplaceQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setFindOpen(false);
                  }
                }}
                placeholder={t("Replace with…")}
                type="text"
                value={replaceQuery}
              />
              <button
                className="h-7 shrink-0 rounded-md border border-border px-2.5 text-xs hover:bg-muted disabled:opacity-40"
                data-slot="office-doc-replace-one"
                disabled={matches.length === 0}
                onClick={handleReplaceOne}
                type="button"
              >
                {t("office.doc.replaceOne", "Replace")}
              </button>
              <button
                className="h-7 shrink-0 rounded-md border border-border px-2.5 text-xs hover:bg-muted disabled:opacity-40"
                data-slot="office-doc-replace-all"
                disabled={matches.length === 0}
                onClick={handleReplaceAll}
                type="button"
              >
                {t("Replace all")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {changesBanner}

      {/* Main page + side comment rail */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className="min-h-0 flex-1 overflow-y-auto bg-(--bg-sunken) sm:px-5 sm:pt-5">
          {/* Page centered on neutral bg; zero margin on mobile (390px) per Figma */}
          <div
            ref={pageRef}
            className="relative mx-auto min-h-full w-full max-w-[760px] bg-card px-5 py-6 text-foreground sm:rounded-[4px] sm:border sm:border-border sm:px-11 sm:py-10 sm:shadow-[0_1px_3px_rgba(0,0,0,0.08)]"
          >
            {showDiffs && diffs.length > 0 ? (
              <div
                className="mb-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs"
                data-slot="office-doc-diffs-panel"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-emerald-700 dark:text-emerald-300">
                    {diffMeta
                      ? t("Changes in version {{version}}", {
                          version: diffMeta.versionNumber,
                        })
                      : t("Recent changes")}
                  </p>
                  {diffMeta ? (
                    <span className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">
                      {diffMeta.actorName} · {relativeTime(diffMeta.createdAt)}
                    </span>
                  ) : null}
                </div>
                {diffs.slice(0, 8).map((d) => (
                  <p
                    className="mt-1.5 font-mono text-[11px] leading-relaxed"
                    key={`${d.location}-${d.after ?? ""}`}
                  >
                    {d.before ? (
                      <span className="mr-1.5 text-muted-foreground line-through">
                        {d.before}
                      </span>
                    ) : null}
                    <span className="text-emerald-700 dark:text-emerald-300">
                      {d.after}
                    </span>
                  </p>
                ))}
              </div>
            ) : null}

            {headerFooterOpen || headerText ? (
              <div
                className="mb-4 border-border/70 border-b pb-2"
                data-slot="office-doc-header-field"
              >
                <input
                  aria-label={t("Document header")}
                  className="w-full truncate bg-transparent text-muted-foreground text-xs outline-none placeholder:text-muted-foreground/60"
                  onBlur={() =>
                    persistHeaderFooter(headerText, footerText, showPageNumber)
                  }
                  onChange={(e) => setHeaderText(e.target.value)}
                  placeholder={t("Document header…")}
                  readOnly={readOnly}
                  type="text"
                  value={headerText}
                />
              </div>
            ) : null}

            {!plainText.trim() ? (
              <p className="pointer-events-none absolute top-6 left-5 text-muted-foreground text-sm sm:top-10 sm:left-12">
                {readOnly
                  ? t("Document is read-only.")
                  : t("Start writing or ask the agent to draft…")}
              </p>
            ) : null}

            <EditorContent editor={editor} />

            {headerFooterOpen || footerText || showPageNumber ? (
              <div
                className="mt-8 flex items-center gap-3 border-border/70 border-t pt-2"
                data-slot="office-doc-footer-field"
              >
                <input
                  aria-label={t("Document footer")}
                  className="min-w-0 flex-1 truncate bg-transparent text-muted-foreground text-xs outline-none placeholder:text-muted-foreground/60"
                  onBlur={() =>
                    persistHeaderFooter(headerText, footerText, showPageNumber)
                  }
                  onChange={(e) => setFooterText(e.target.value)}
                  placeholder={t("Document footer…")}
                  readOnly={readOnly}
                  type="text"
                  value={footerText}
                />
                <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                  <input
                    checked={showPageNumber}
                    disabled={readOnly}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setShowPageNumber(checked);
                      persistHeaderFooter(headerText, footerText, checked);
                    }}
                    type="checkbox"
                  />
                  <span>{t("Page number")}</span>
                  {showPageNumber ? (
                    <span className="tabular-nums text-muted-foreground/80">
                      ·{" "}
                      {t("office.doc.pageNumberPreview", "Page {{number}}", {
                        number: 1,
                      })}
                    </span>
                  ) : null}
                </label>
              </div>
            ) : null}

            {askChip && (onAskAgent || (onTargetedEdit && !readOnly)) ? (
              <div
                className="absolute z-10 flex items-center gap-1 rounded-lg border border-border bg-(--bg-surface) p-1 shadow-[0_4px_12px_rgba(0,0,0,0.08)]"
                onMouseDown={(event) => event.preventDefault()}
                role="toolbar"
                style={{ top: askChip.top, left: askChip.left }}
              >
                {onTargetedEdit && !readOnly ? (
                  <button
                    className="flex items-center gap-1.5 rounded-md bg-muted/60 py-1 pr-2.5 pl-2 font-medium text-[12.5px] text-(--text-strong) hover:bg-muted"
                    data-slot="office-doc-edit-agent"
                    onClick={() => {
                      onTargetedEdit(selectedQuote || plainText.slice(0, 160));
                      setAskChip(null);
                    }}
                    type="button"
                  >
                    <IconPencil
                      aria-hidden="true"
                      className="size-3.5 text-[#0284C7] dark:text-[#38BDF8]"
                    />
                    {t("Edit with agent")}
                  </button>
                ) : null}
                {onTargetedEdit && !readOnly && onAskAgent ? (
                  <span
                    aria-hidden="true"
                    className="h-4 w-px shrink-0 bg-border"
                  />
                ) : null}
                {onAskAgent ? (
                  <button
                    className="flex items-center gap-1.5 rounded-md py-1 pr-2.5 pl-2 font-medium text-[12.5px] text-(--text-strong) hover:bg-muted"
                    data-slot="office-doc-ask-agent"
                    onClick={() => {
                      onAskAgent(selectedQuote || plainText.slice(0, 160));
                      setAskChip(null);
                    }}
                    type="button"
                  >
                    <IconMessageQuestion
                      aria-hidden="true"
                      className="size-3.5"
                    />
                    {t("Ask the agent")}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        {/* Desktop comment sidebar */}
        {commentsOpen ? (
          <aside className="hidden w-72 shrink-0 flex-col border-l border-border bg-card p-3 sm:flex">
            <p className="mb-2 font-semibold text-xs text-foreground">
              {t("Comments")} ({activeComments.length})
            </p>
            <div className="flex-1 space-y-2 overflow-y-auto">
              {activeComments.length === 0 ? (
                <p className="text-muted-foreground text-xs">
                  {t("No open comments.")}
                </p>
              ) : (
                activeComments.map((c) => (
                  <div
                    className="rounded-lg border border-border bg-background p-2.5 text-xs"
                    key={c.id}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">
                        {c.authorName}
                      </span>
                      {onResolveComment ? (
                        <button
                          className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                          onClick={() => onResolveComment(c.id, true)}
                          type="button"
                        >
                          <IconCheck aria-hidden="true" className="size-3" />
                          {t("Resolve")}
                        </button>
                      ) : null}
                    </div>
                    <p className="mt-1 text-foreground/90">{c.body}</p>
                  </div>
                ))
              )}
            </div>
            {onAddComment ? (
              <div className="mt-2 border-t border-border pt-2">
                <textarea
                  className="w-full rounded-md border border-border bg-background p-2 text-xs text-foreground outline-none focus:ring-2 focus:ring-ring"
                  onChange={(e) => setCommentDraft(e.target.value)}
                  placeholder={t("Comment or mention @agent…")}
                  rows={2}
                  value={commentDraft}
                />
                <Button
                  className="mt-1.5 h-7 w-full text-xs"
                  disabled={!commentDraft.trim()}
                  onClick={submitComment}
                  size="sm"
                  type="button"
                >
                  {t("Comment")}
                </Button>
              </div>
            ) : null}
          </aside>
        ) : null}

        {/* Mobile (390px) fixed bottom comment card per Figma */}
        {commentsOpen && activeComments.length > 0 ? (
          <div className="fixed inset-x-3 bottom-3 z-30 rounded-xl border border-border bg-card p-3 shadow-lg sm:hidden">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-xs text-foreground">
                {activeComments[0]?.authorName}
              </span>
              <button
                className="text-muted-foreground text-xs"
                onClick={() => setCommentsOpen(false)}
                type="button"
              >
                {t("Close")}
              </button>
            </div>
            <p className="mt-1 text-xs text-foreground/90">
              {activeComments[0]?.body}
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ToolbarSep() {
  return (
    <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />
  );
}

function ToolbarBtn({
  icon,
  label,
  active,
  disabled,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "grid size-[26px] shrink-0 place-items-center rounded-md text-(--text-default) hover:bg-muted hover:text-foreground disabled:opacity-40",
        active && "bg-muted text-foreground",
      )}
      disabled={disabled}
      onClick={onClick}
      title={label}
      type="button"
    >
      {icon}
    </button>
  );
}
