/** The board's tools, its zoom and its mini-map (Figma Quadros 05), floating over the canvas. */
import type { BoardShapeVariant } from "@openbot/shared/boards";
import {
  IconCircle,
  IconHandStop,
  IconMap,
  IconMinus,
  IconPencil,
  IconPlus,
  IconRoute,
  IconSearch,
  IconSquare,
  IconSquareRotated,
  IconX,
  IconZoomScan,
} from "@tabler/icons-react";
import { useReactFlow, useStore } from "@xyflow/react";
import type { ComponentType, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type BoardToolMode = "select" | "hand" | "connect" | "pencil";

const TOOL =
  "flex size-9 shrink-0 items-center justify-center rounded-[8px] text-(--text-default) outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus) aria-pressed:bg-(--bg-selected) aria-pressed:text-(--text-strong) data-popup-open:bg-(--bg-selected)";

export const FLOATING =
  "border border-(--border-default) bg-(--bg-canvas) dark:bg-(--bg-surface)";

/** The frame's filled arrow; Tabler has only the outlined one at this weight. */
function Arrow() {
  return (
    <svg aria-hidden height="15" viewBox="0 0 14 15" width="14">
      <path
        d="M1 1 13 6 7.6 7.9 5.2 13.4Z"
        fill="currentColor"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.4"
      />
    </svg>
  );
}

function Tool({
  label,
  keys,
  pressed,
  onClick,
  children,
}: {
  label: string;
  keys?: string;
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            aria-keyshortcuts={keys}
            aria-label={label}
            aria-pressed={pressed}
            className={TOOL}
            onClick={onClick}
            type="button"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="top">
        {label}
        {keys ? ` · ${keys}` : ""}
      </TooltipContent>
    </Tooltip>
  );
}

const SHAPES: {
  shape: BoardShapeVariant;
  label: string;
  icon: ComponentType<{ className?: string }>;
}[] = [
  { shape: "rectangle", label: "Rectangle", icon: IconSquare },
  { shape: "ellipse", label: "Ellipse", icon: IconCircle },
  { shape: "diamond", label: "Dashed box", icon: IconSquareRotated },
];

export function BoardTools({
  mode,
  onMode,
  onNote,
  onText,
  onShape,
  searching,
  onSearch,
  children,
}: {
  mode: BoardToolMode;
  onMode: (mode: BoardToolMode) => void;
  onNote: () => void;
  onText: () => void;
  onShape: (shape: BoardShapeVariant) => void;
  searching: boolean;
  onSearch: () => void;
  /** "+ Adicionar nó". */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div
      aria-label={t("Board tools")}
      className={cn(
        "absolute bottom-4 left-1/2 z-10 flex max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-[2px] overflow-x-auto rounded-[14px] p-[6px] shadow-[0px_6px_20px_0px_#0000001a] [scrollbar-width:none]",
        FLOATING,
      )}
      role="toolbar"
    >
      <Tool
        keys="V"
        label={t("Select")}
        onClick={() => onMode("select")}
        pressed={mode === "select"}
      >
        <Arrow />
      </Tool>
      <Tool
        keys="H"
        label={t("Move the canvas")}
        onClick={() => onMode("hand")}
        pressed={mode === "hand"}
      >
        <IconHandStop className="size-[18px]" />
      </Tool>
      <Tool keys="N" label={t("Note")} onClick={onNote}>
        <span className="size-[15px] rounded-[2px] border-(--text-default) border-[1.2px] bg-[#ffdb66]" />
      </Tool>
      <Tool keys="T" label={t("Text")} onClick={onText}>
        <span className="font-semibold text-[14px] leading-[17px]">T</span>
      </Tool>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button aria-label={t("Shape")} className={TOOL} type="button">
              <IconCircle className="size-[18px]" />
            </button>
          }
        />
        <DropdownMenuContent
          align="center"
          className="w-44"
          side="top"
          sideOffset={12}
        >
          {SHAPES.map(({ shape, label, icon: Glyph }) => (
            <DropdownMenuItem key={shape} onClick={() => onShape(shape)}>
              <Glyph className="size-4" />
              {t(label)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Tool
        keys="L"
        label={t("Connect")}
        onClick={() => onMode(mode === "connect" ? "select" : "connect")}
        pressed={mode === "connect"}
      >
        <IconRoute className="size-[18px]" />
      </Tool>
      <Tool
        keys="P"
        label={t("Pencil")}
        onClick={() => onMode(mode === "pencil" ? "select" : "pencil")}
        pressed={mode === "pencil"}
      >
        <IconPencil className="size-[18px]" />
      </Tool>
      <span
        aria-hidden
        className="h-[22px] w-px shrink-0 bg-(--border-default)"
      />
      <Tool
        label={t("Search the board")}
        onClick={onSearch}
        pressed={searching}
      >
        <IconSearch className="size-[18px]" />
      </Tool>
      {children}
    </div>
  );
}

export function BoardZoom({
  onFit,
  miniMap,
  onMiniMap,
  raised,
}: {
  onFit: () => void;
  miniMap?: boolean;
  onMiniMap?: () => void;
  /** Over the tools, when the canvas is too narrow for both on one line. */
  raised?: boolean;
}) {
  const { t } = useTranslation();
  const flow = useReactFlow();
  const zoom = useStore((state) => state.transform[2]);
  return (
    <div
      className={cn(
        "absolute left-4 z-10 flex items-center gap-[2px] rounded-[10px] p-[4px] shadow-[0px_4px_16px_0px_#00000014]",
        raised ? "bottom-[78px]" : "bottom-4",
        FLOATING,
      )}
      data-slot="board-zoom"
    >
      <button
        aria-label={t("Zoom out")}
        className={TOOL}
        onClick={() => void flow.zoomOut({ duration: 150 })}
        type="button"
      >
        <IconMinus className="size-[16px]" />
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              aria-label={t("Zoom: {{percent}}%", {
                percent: Math.round(zoom * 100),
              })}
              className="min-w-[45px] rounded-[6px] px-[6px] text-center font-medium text-(--text-default) text-[12.5px] tabular-nums leading-[15px] outline-none focus-visible:ring-2 focus-visible:ring-(--border-focus)"
              type="button"
            >
              {Math.round(zoom * 100)}%
            </button>
          }
        />
        <DropdownMenuContent className="w-52" side="top" sideOffset={14}>
          <DropdownMenuItem onClick={() => void flow.zoomTo(1)}>
            <IconSquare />
            {t("Actual size (100%)")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onFit}>
            <IconZoomScan />
            {t("See the whole board")}
          </DropdownMenuItem>
          {onMiniMap ? (
            <DropdownMenuItem onClick={onMiniMap}>
              <IconMap />
              {miniMap ? t("Hide the mini-map") : t("Show the mini-map")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        aria-label={t("Zoom in")}
        className={TOOL}
        onClick={() => void flow.zoomIn({ duration: 150 })}
        type="button"
      >
        <IconPlus className="size-[18px]" />
      </button>
    </div>
  );
}

export function BoardSearch({
  query,
  found,
  onQuery,
  onClose,
}: {
  query: string;
  found: number;
  onQuery: (query: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <search
      className={cn(
        "absolute bottom-[78px] left-1/2 z-10 flex h-10 w-[340px] max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-2 rounded-[12px] pr-1.5 pl-3 shadow-[0px_6px_20px_0px_#0000001a]",
        FLOATING,
      )}
    >
      <IconSearch
        aria-hidden
        className="size-[15px] shrink-0 text-(--text-muted)"
      />
      <input
        aria-label={t("Search the board")}
        // biome-ignore lint/a11y/noAutofocus: the person just opened the search.
        autoFocus
        className="min-w-0 flex-1 bg-transparent text-(--text-strong) text-[13px] outline-none placeholder:text-(--text-faint)"
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
        placeholder={t("Search the board")}
        value={query}
      />
      {query.trim() ? (
        <span
          aria-live="polite"
          className="shrink-0 text-(--text-muted) text-[12px] tabular-nums"
        >
          {found}
        </span>
      ) : null}
      <button
        aria-label={t("Close search")}
        className="flex size-7 items-center justify-center rounded-[8px] text-(--text-muted) outline-none hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
        onClick={onClose}
        type="button"
      >
        <IconX className="size-[15px]" />
      </button>
    </search>
  );
}
