/**
 * The inside of a Live Page (#774, #786), the same in the panel beside a conversation and on its
 * own screen. Figma "Páginas" 03 (page), 04 (mark and ask), 05 (preview of the change), 07 (saved).
 *
 * The person marks rows of a table, words of a text or a whole block and says what to change. The
 * agent's answer is a PROPOSAL: it is drawn over the block and only "Accept" saves a version.
 */
import type {
  PageBlock,
  PageDetail,
  PageEditProposalResponse,
} from "@openbot/shared/pages";
import {
  IconArrowUp,
  IconCopy,
  IconMessageCircle,
  IconPencil,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useIsMobile } from "@/hooks/use-mobile";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { askPageAgent, pageKeys } from "@/lib/pages";
import {
  blockName,
  pageTable,
  proposalLine,
  proposedRows,
} from "@/lib/pages/present";
import {
  acceptPageEdit,
  discardPageEdit,
  PageRequestError,
  proposePageEdit,
} from "@/lib/pages/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { PageBlockView } from "./page-blocks";
import { PageTableBlock, type RowRange } from "./page-table";

/** What the person marked: one block, and inside it some rows or some words. */
type Marked = {
  block: PageBlock;
  rows?: RowRange;
  text?: string;
  /** Where the request box opens, from the top of the block; under the block when absent. */
  bottom?: number;
};

type Change =
  | { state: "asking" }
  | { state: "ready"; proposal: PageEditProposalResponse };

/** These answer a press themselves, so only their own button asks for a change. */
const INTERACTIVE = new Set([
  "PageForm",
  "Calculator",
  "Explorer",
  "FilterBar",
  "ApprovalsBlock",
]);

const isFigures = (block: PageBlock) => block.component === "KpiCard";

/** Numbers that follow each other sit side by side (Figma "Números"). */
function grouped(blocks: readonly PageBlock[]): PageBlock[][] {
  const groups: PageBlock[][] = [];
  for (const block of blocks) {
    const last = groups.at(-1);
    if (last && isFigures(block) && isFigures(last[0])) last.push(block);
    else groups.push([block]);
  }
  return groups;
}

export function PageBody({
  page,
  agentId,
  wide = false,
}: {
  page: PageDetail;
  agentId?: string;
  /** On its own screen the column is 800 wide and centred; in the panel it is the panel's. */
  wide?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const agents = useQuery(agentListQueryOptions());
  const owner = page.ownerAgentId ?? agentId;
  const agent = agents.data?.find((each) => each.id === owner);
  const agentName = agent?.name ?? t("The agent");

  const [marked, setMarked] = useState<Marked | null>(null);
  const [changes, setChanges] = useState<Record<string, Change>>({});
  const [quote, setQuote] = useState<{ label: string; text: string } | null>(
    null,
  );
  const askField = useRef<HTMLInputElement>(null);
  const column = useRef<HTMLDivElement>(null);

  const setChange = (blockId: string, change: Change | null) =>
    setChanges((current) => {
      const next = { ...current };
      if (change) next[blockId] = change;
      else delete next[blockId];
      return next;
    });

  // A proposal nobody answered would block the next request on that block: leaving discards it.
  const open = useRef(changes);
  open.current = changes;
  useEffect(
    () => () => {
      for (const change of Object.values(open.current))
        if (change.state === "ready")
          void discardPageEdit(page.id, change.proposal.editId).catch(() => {});
    },
    [page.id],
  );

  // Escape or a press outside the marked block puts the mark away.
  useEffect(() => {
    if (!marked) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMarked(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(`[data-page-block-id="${marked.block.id}"]`))
        return;
      setMarked(null);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [marked]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: pageKeys.detail(page.id) });
    void queryClient.invalidateQueries({
      queryKey: pageKeys.versions(page.id),
    });
  };
  const failed = (error: unknown, fallback: string) =>
    toast.add({
      title: error instanceof Error && error.message ? error.message : fallback,
      type: "error",
    });

  const request = async (mark: Marked, instruction: string) => {
    const blockId = mark.block.id;
    setMarked(null);
    setChange(blockId, { state: "asking" });
    try {
      const proposal = await proposePageEdit(page.id, {
        blockId,
        instruction,
        ...(mark.rows
          ? {
              selection: {
                rows: Array.from(
                  { length: mark.rows.to - mark.rows.from + 1 },
                  (_, index) => (mark.rows?.from ?? 0) + index,
                ),
              },
            }
          : mark.text
            ? { selection: { text: mark.text } }
            : {}),
      });
      setChange(blockId, { state: "ready", proposal });
    } catch (error) {
      setChange(blockId, null);
      failed(error, t("Couldn't prepare this change."));
    }
  };

  const accept = useMutation({
    mutationFn: (proposal: PageEditProposalResponse) =>
      acceptPageEdit(page.id, proposal.editId, proposal.baseVersion),
    onSuccess: (_, proposal) => {
      setChange(proposal.blockId, null);
      refresh();
    },
    onError: (error, proposal) => {
      // The page moved on under this proposal: it cannot be accepted any more.
      if (error instanceof PageRequestError && error.status === 409) {
        setChange(proposal.blockId, null);
        refresh();
        toast.add({
          title: t(
            "The page changed in the meantime. Ask for the change again.",
          ),
          type: "warning",
        });
        return;
      }
      failed(error, t("Couldn't save this change."));
    },
  });

  const discard = (proposal: PageEditProposalResponse) => {
    setChange(proposal.blockId, null);
    void discardPageEdit(page.id, proposal.editId).catch(() => {});
  };

  const ask = useMutation({
    mutationFn: (text: string) => askPageAgent(page.id, text),
    onSuccess: (res, text) => {
      // The new conversation sends it, as the first message of any other; before, it opened empty.
      stashFirstMessage(
        res.channelId,
        `${t("About the page “{{title}}” ({{id}}):", { title: page.title, id: page.id })}\n\n${text}`,
      );
      setQuote(null);
      void navigate({
        params: { channelId: res.channelId },
        to: "/channel/$channelId",
      });
    },
    onError: (error) =>
      failed(error, t("Couldn't open conversation about this page.")),
  });

  const labelOf = (mark: Marked) => {
    if (mark.rows) {
      const count = mark.rows.to - mark.rows.from + 1;
      return count === 1
        ? t("1 row of the table")
        : t("{{count}} rows of the table", { count });
    }
    if (mark.text) return t("Marked excerpt");
    const name = blockName(mark.block);
    return name ? `“${name}”` : t("This block");
  };
  const textOf = (mark: Marked) => {
    if (mark.rows)
      return pageTable(mark.block)
        .rows.slice(mark.rows.from, mark.rows.to + 1)
        .map((cells) => cells.join("\t"))
        .join("\n");
    if (mark.text) return mark.text;
    if (mark.block.component === "Table") {
      const table = pageTable(mark.block);
      return [table.columns, ...table.rows]
        .map((cells) => cells.join("\t"))
        .join("\n");
    }
    const drawn = column.current?.querySelector<HTMLElement>(
      `[data-page-block-id="${CSS.escape(mark.block.id)}"] [data-slot="block-content"]`,
    );
    return drawn?.innerText.trim() ?? blockName(mark.block) ?? "";
  };

  const wordsIn = (element: HTMLElement) => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0)
      return null;
    if (!element.contains(selection.getRangeAt(0).commonAncestorContainer))
      return null;
    return selection.toString().trim().slice(0, 2_000) || null;
  };

  const drawBlock = (block: PageBlock) => {
    const change = changes[block.id];
    const isMarked = marked?.block.id === block.id;
    const canAsk = !change;
    const onFormSubmit: Parameters<typeof PageBlockView>[0]["onFormSubmit"] = ({
      blockId,
      submitMode,
      values,
    }) =>
      ask.mutate(
        t(
          submitMode === "approval"
            ? "Approval request for block {{blockId}}: {{values}}"
            : "Form submission for block {{blockId}}: {{values}}",
          { blockId, values: JSON.stringify(values) },
        ),
      );
    const view = (shown: PageBlock, body?: ReactNode) => (
      <PageBlockView
        approvals={page.approvals}
        block={shown}
        body={body}
        onExplorerAsk={owner ? ({ message }) => ask.mutate(message) : undefined}
        onFormSubmit={onFormSubmit}
      />
    );

    let content: ReactNode;
    if (change)
      content = (
        <ProposedChange
          agent={agent}
          agentName={agentName}
          block={block}
          change={change}
          draw={view}
          onAccept={(proposal) => accept.mutate(proposal)}
          onDiscard={discard}
          saving={accept.isPending}
        />
      );
    else if (block.component === "Table")
      content = view(
        block,
        <PageTableBlock
          block={block}
          marked={isMarked ? (marked?.rows ?? null) : null}
          onMark={(rows, bottom) => setMarked({ block, rows, bottom })}
          onStart={() => setMarked(null)}
        />,
      );
    else content = view(block);

    const pressable = canAsk && !INTERACTIVE.has(block.component);
    return (
      <div
        className={cn(
          "group/block relative min-w-0 rounded-xl",
          isMarked &&
            !marked?.rows &&
            "outline-2 outline-(--status-info) outline-offset-4",
        )}
        data-page-block-component={block.component}
        data-page-block-id={block.id}
        key={block.id}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the pencil button beside it is the keyboard's way in. */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: same. */}
        <div
          data-slot="block-content"
          onClick={
            pressable && block.component !== "Table"
              ? (event) => {
                  if ((event.target as Element).closest("a,button,input"))
                    return;
                  const words = wordsIn(event.currentTarget);
                  setMarked(words ? { block, text: words } : { block });
                }
              : undefined
          }
        >
          {content}
        </div>
        {canAsk && !isMarked ? (
          <Button
            aria-label={t("Ask to change {{name}}", {
              name: blockName(block) ?? t("This block"),
            })}
            className="absolute -top-3 right-2 z-10 bg-(--bg-surface) opacity-0 shadow-card focus-visible:opacity-100 group-hover/block:opacity-100 max-sm:hidden"
            onClick={() => setMarked({ block })}
            size="icon-sm"
            type="button"
            variant="outline"
          >
            <IconPencil className="size-3.5" />
          </Button>
        ) : null}
        {isMarked && marked ? (
          <AskForChange
            key={`${marked.rows?.from}-${marked.rows?.to}-${marked.text ?? ""}`}
            label={labelOf(marked)}
            onAsk={(instruction) => void request(marked, instruction)}
            onComment={() => {
              setQuote({ label: labelOf(marked), text: textOf(marked) });
              setMarked(null);
              askField.current?.focus();
            }}
            onCopy={async () => {
              try {
                await navigator.clipboard.writeText(textOf(marked));
                toast.add({ title: t("Copied") });
              } catch {
                toast.add({ title: t("Couldn't copy."), type: "error" });
              }
            }}
            top={marked.bottom}
          />
        ) : null}
      </div>
    );
  };

  // The title is drawn by the page; a first block that repeats it would say it twice.
  const blocks =
    page.document.blocks[0]?.component === "Title" &&
    String(page.document.blocks[0].props.text ?? "").trim() ===
      page.title.trim()
      ? page.document.blocks.slice(1)
      : page.document.blocks;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-page-id={page.id}
      data-slot="saved-page"
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div
          className={cn(
            "flex flex-col gap-5 px-10 pt-8 pb-40 max-sm:gap-3.5 max-sm:px-4 max-sm:pt-5",
            wide && "mx-auto w-full max-w-[880px] max-sm:pt-1",
          )}
          ref={column}
        >
          <h1
            className={cn(
              "font-semibold text-(--text-strong) text-[24px] leading-[29px] tracking-[-0.01em]",
              wide && "max-sm:hidden",
            )}
          >
            {page.title}
          </h1>
          {blocks.length === 0 ? (
            <p className="py-8 text-center text-(--text-muted) text-sm">
              {t("This page has no blocks yet.")}
            </p>
          ) : (
            grouped(blocks).map((group) =>
              isFigures(group[0]) ? (
                <div
                  className="grid grid-cols-[repeat(auto-fit,minmax(96px,1fr))] gap-3"
                  data-slot="page-figures"
                  key={group[0].id}
                >
                  {group.map(drawBlock)}
                </div>
              ) : (
                drawBlock(group[0])
              ),
            )
          )}
        </div>
      </div>
      <AskAboutPage
        busy={ask.isPending}
        field={askField}
        onAsk={(question) =>
          ask.mutate(
            quote
              ? `${quote.text
                  .split("\n")
                  .map((line) => `> ${line}`)
                  .join("\n")}\n\n${question}`
              : question,
          )
        }
        onDropQuote={() => setQuote(null)}
        quote={quote?.label}
      />
    </div>
  );
}

/** "2 linhas da tabela · Comentar · Copiar" and the request (Figma 353:451313). */
function AskForChange({
  label,
  onAsk,
  onComment,
  onCopy,
  top,
}: {
  label: string;
  onAsk: (instruction: string) => void;
  onComment: () => void;
  onCopy: () => void;
  top?: number;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const action =
    "flex h-6 items-center gap-1 rounded-md px-1.5 text-(--text-muted) text-[12.5px] outline-none hover:bg-(--app-hover) hover:text-(--text-strong) focus-visible:ring-2 focus-visible:ring-(--border-focus)";
  return (
    <form
      aria-label={t("Ask for a change")}
      className="absolute left-1/2 z-30 w-[400px] max-w-[calc(100%-8px)] -translate-x-1/2 scroll-mb-4 rounded-xl border border-(--border-default) bg-(--bg-surface) p-3 shadow-[0_8px_24px_#0000001f]"
      data-slot="page-change-box"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim()) onAsk(text.trim());
      }}
      ref={box}
      style={{ top: top === undefined ? "calc(100% + 12px)" : top + 8 }}
    >
      <div className="flex h-6 items-center gap-1.5">
        <span className="min-w-0 truncate font-medium text-(--text-default) text-[12.5px]">
          {label}
        </span>
        <button
          className={cn(action, "ml-1.5")}
          onClick={onComment}
          type="button"
        >
          <IconMessageCircle className="size-[13px]" />
          {t("Comment")}
        </button>
        <button className={action} onClick={onCopy} type="button">
          <IconCopy className="size-[13px]" />
          {t("Copy")}
        </button>
      </div>
      <div className="mt-2.5 flex h-11 items-center gap-2 rounded-[10px] border border-(--status-info) bg-(--bg-surface) pr-2 pl-3 focus-within:ring-2 focus-within:ring-(--tint-info)">
        <input
          aria-label={t("What should change?")}
          // biome-ignore lint/a11y/noAutofocus: the person just marked this to say what to change.
          autoFocus
          className="min-w-0 flex-1 bg-transparent text-(--text-strong) text-[13.5px] outline-none placeholder:text-(--text-faint)"
          maxLength={2_000}
          onChange={(event) => setText(event.target.value)}
          placeholder={t("What should change?")}
          value={text}
        />
        <Button
          aria-label={t("Send")}
          className="size-7 rounded-lg"
          disabled={!text.trim()}
          size="icon-sm"
          type="submit"
        >
          <IconArrowUp className="size-3.5" />
        </Button>
      </div>
      <p className="mt-2.5 text-(--text-faint) text-[12px] leading-[15px]">
        {t(
          "The agent changes only what you marked. You see it before it counts.",
        )}
      </p>
    </form>
  );
}

/** The proposal over its block: who proposes what, the way back, and Accept (Figma 353:452095). */
function ProposedChange({
  agent,
  agentName,
  block,
  change,
  draw,
  onAccept,
  onDiscard,
  saving,
}: {
  agent?: { id: string; avatarImageUrl?: string | null; avatarSeed?: string };
  agentName: string;
  block: PageBlock;
  change: Change;
  draw: (block: PageBlock) => ReactNode;
  onAccept: (proposal: PageEditProposalResponse) => void;
  onDiscard: (proposal: PageEditProposalResponse) => void;
  saving: boolean;
}) {
  const { t } = useTranslation();
  const [showBefore, setShowBefore] = useState(false);
  const proposal = change.state === "ready" ? change.proposal : null;
  const isTable =
    block.component === "Table" &&
    (!proposal || proposal.after.component === "Table");
  const shown = !proposal || showBefore ? block : proposal.after;
  return (
    <section
      aria-label={t("Proposed change")}
      className="overflow-hidden rounded-xl border border-(--status-info) bg-(--bg-surface)"
      data-slot="page-proposal"
    >
      <div className="flex min-h-11 flex-wrap items-center gap-2 bg-(--tint-info) px-3 py-2">
        <AgentFace
          imageUrl={agent?.avatarImageUrl}
          name={agentName}
          seed={agent?.avatarSeed || agent?.id || agentName}
          size={18}
          state={proposal ? "idle" : "working"}
        />
        <p
          aria-live="polite"
          className="min-w-0 flex-1 truncate font-medium text-(--text-strong) text-[12.5px] max-sm:basis-[calc(100%-26px)]"
        >
          {proposal
            ? proposalLine(
                (key, values) => t(key, values ?? {}),
                agentName,
                proposal.before,
                proposal.after,
              )
            : t("{{agent}} is preparing the change", { agent: agentName })}
        </p>
        {proposal ? (
          <div className="flex shrink-0 items-center gap-2">
            <Button
              aria-pressed={showBefore}
              className="h-7 px-2.5 text-[12.5px]"
              onClick={() => setShowBefore((was) => !was)}
              size="sm"
              type="button"
              variant="outline"
            >
              {showBefore ? t("See after") : t("See before")}
            </Button>
            <Button
              className="h-7 px-2.5 text-[12.5px]"
              disabled={saving}
              onClick={() => onDiscard(proposal)}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("Discard")}
            </Button>
            <Button
              className="h-7 px-2.5 text-[12.5px]"
              disabled={saving}
              onClick={() => onAccept(proposal)}
              size="sm"
              type="button"
            >
              {t("Accept")}
            </Button>
          </div>
        ) : null}
      </div>
      {isTable ? (
        <PageTableBlock
          block={shown}
          proposed={
            proposal && !showBefore
              ? proposedRows(proposal.before, proposal.after)
              : proposedRows(block, block)
          }
        />
      ) : (
        <div className={cn("p-3", !proposal && "opacity-60")}>
          {draw(shown)}
        </div>
      )}
    </section>
  );
}

/** The field at the foot of the page (Figma "Pergunte sobre esta página"). */
function AskAboutPage({
  busy,
  field,
  onAsk,
  onDropQuote,
  quote,
}: {
  busy: boolean;
  field: React.RefObject<HTMLInputElement | null>;
  onAsk: (question: string) => void;
  onDropQuote: () => void;
  quote?: string;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [text, setText] = useState("");
  return (
    <form
      className="shrink-0 border-(--border-default) border-t bg-(--bg-canvas) px-4 py-[13px] max-sm:py-2.5 max-sm:pb-[max(10px,env(safe-area-inset-bottom))]"
      data-slot="page-ask-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim() || busy) return;
        onAsk(text.trim());
      }}
    >
      <div className="flex h-9 items-center gap-2 rounded-full border border-(--border-default) bg-(--bg-surface) pr-1.5 pl-3.5 focus-within:border-(--border-focus) max-sm:h-11 max-sm:rounded-xl">
        {quote ? (
          <span className="flex h-6 max-w-[45%] shrink-0 items-center gap-1 rounded-md bg-(--tint-info) pr-1 pl-2 text-(--status-info) text-[12px]">
            <span className="truncate">{quote}</span>
            <button
              aria-label={t("Remove excerpt")}
              className="grid size-4 shrink-0 place-items-center rounded hover:bg-(--app-hover)"
              onClick={onDropQuote}
              type="button"
            >
              <IconX className="size-3" />
            </button>
          </span>
        ) : null}
        <input
          aria-label={t("Ask about this page")}
          className="min-w-0 flex-1 bg-transparent text-(--text-strong) text-[13.5px] outline-none placeholder:text-(--text-faint) max-sm:text-[16px]"
          onChange={(event) => setText(event.target.value)}
          placeholder={
            isMobile
              ? t("Ask, or request a change")
              : t("Ask, or request a change on this page")
          }
          ref={field}
          value={text}
        />
        {text.trim() || busy ? (
          <Button
            aria-label={t("Send")}
            className="size-7 shrink-0 rounded-full"
            disabled={busy}
            size="icon-sm"
            type="submit"
          >
            <IconArrowUp className="size-3.5" />
          </Button>
        ) : (
          <IconArrowUp
            aria-hidden
            className="mr-1.5 size-[18px] shrink-0 text-(--text-muted) sm:hidden"
          />
        )}
      </div>
    </form>
  );
}
