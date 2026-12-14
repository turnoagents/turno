/**
 * A page's table (Figma Páginas 03, 04 and 05): rows a person can mark, the two marked rows framed
 * in blue, and, over a proposal, the rows that leave struck through and the new ones tinted green.
 */
import type { PageBlock } from "@openbot/shared/pages";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type ProposedRow, pageTable, statusTone } from "@/lib/pages/present";
import { cn } from "@/lib/utils";

const TONE = {
  info: "bg-(--tint-info) text-(--status-info)",
  muted: "bg-(--bg-muted) text-(--text-default)",
  success: "bg-(--tint-success) text-(--status-online)",
  warning: "bg-(--tint-warning) text-(--text-warning)",
  danger: "bg-(--tint-danger) text-(--status-danger)",
} as const;

function Cell({ text, off }: { text: string; off?: boolean }) {
  const tone = statusTone(text);
  if (!tone) return <>{text}</>;
  return (
    <span
      className={cn(
        "inline-flex h-[19px] max-w-full items-center whitespace-nowrap rounded-full px-2 font-medium text-[12px] leading-none",
        TONE[off ? "muted" : tone],
      )}
    >
      {text}
    </span>
  );
}

export type RowRange = { from: number; to: number };

export function PageTableBlock({
  block,
  marked,
  onMark,
  onStart,
  proposed,
}: {
  block: PageBlock;
  /** The rows the person marked; consecutive, as a drag or a Shift press leaves them. */
  marked?: RowRange | null;
  /** Called with the marked rows; absent on a table nobody can ask to change. */
  onMark?: (range: RowRange, bottom: number) => void;
  /** A drag began: whatever was open over the table gets out of its way. */
  onStart?: () => void;
  /** Draw this comparison instead of the block's own rows. */
  proposed?: ProposedRow[];
}) {
  const { t } = useTranslation();
  const { columns, rows } = pageTable(block);
  const shown: ProposedRow[] =
    proposed ?? rows.map((cells) => ({ cells, state: "same" as const }));
  const body = useRef<HTMLTableSectionElement>(null);
  /** Rows under a drag that has not ended; what asks for the change waits for its end. */
  const [dragged, setDragged] = useState<{ start: number; end: number } | null>(
    null,
  );
  const byMouse = useRef(false);
  const range = dragged
    ? {
        from: Math.min(dragged.start, dragged.end),
        to: Math.max(dragged.start, dragged.end),
      }
    : marked;
  const from = range?.from;
  const to = range?.to;
  const [frame, setFrame] = useState<{ top: number; height: number } | null>(
    null,
  );

  // The blue frame sits on the real rows, so a cell that wraps is inside it too.
  useLayoutEffect(() => {
    const list = body.current?.children as
      | HTMLCollectionOf<HTMLElement>
      | undefined;
    const first = from === undefined ? undefined : list?.[from];
    const last = to === undefined ? undefined : list?.[to];
    setFrame(
      first && last
        ? {
            top: first.offsetTop,
            height: last.offsetTop + last.offsetHeight - first.offsetTop,
          }
        : null,
    );
  }, [from, to]);

  const mark = (from: number, to: number) => {
    const range = { from: Math.min(from, to), to: Math.max(from, to) };
    const last = body.current?.children[range.to];
    const frameTop = last
      ?.closest("[data-page-block-id]")
      ?.getBoundingClientRect().top;
    onMark?.(
      range,
      last && frameTop !== undefined
        ? last.getBoundingClientRect().bottom - frameTop
        : 0,
    );
  };
  const canMark = Boolean(onMark) && !proposed;
  const markLatest = useRef(mark);
  markLatest.current = mark;
  // The drag ends wherever the button is let go, inside the table or not.
  useEffect(() => {
    if (!dragged) return;
    const end = () => {
      setDragged(null);
      markLatest.current(dragged.start, dragged.end);
    };
    window.addEventListener("pointerup", end);
    return () => window.removeEventListener("pointerup", end);
  }, [dragged]);

  return (
    <div
      className={cn(
        "relative overflow-x-auto",
        !proposed && "rounded-xl border border-(--border-default)",
      )}
    >
      <table className="w-full text-left text-[13px] text-(--text-strong)">
        {columns.length > 0 ? (
          <thead className="bg-(--bg-sunken) text-(--text-default)">
            <tr>
              {columns.map((column, index) => (
                <th
                  className="h-[41px] px-4 font-normal max-sm:px-3"
                  // biome-ignore lint/suspicious/noArrayIndexKey: columns have no id and never reorder.
                  key={index}
                  scope="col"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
        ) : null}
        {shown.length === 0 ? (
          <tbody>
            <tr className="border-(--border-default) border-t">
              <td
                className="px-4 py-3 text-(--text-muted) max-sm:px-3"
                colSpan={Math.max(columns.length, 1)}
              >
                {t("Nothing here yet.")}
              </td>
            </tr>
          </tbody>
        ) : null}
        <tbody ref={body}>
          {shown.map((row, index) => {
            const isMarked = range && index >= range.from && index <= range.to;
            const off = row.state === "removed";
            return (
              <tr
                aria-selected={canMark ? Boolean(isMarked) : undefined}
                className={cn(
                  "border-(--border-default) border-t outline-none",
                  canMark &&
                    "cursor-pointer select-none hover:bg-(--app-hover) focus-visible:bg-(--app-hover)",
                  off && "text-(--text-faint) line-through",
                  row.state === "added" && "bg-(--tint-success)",
                )}
                data-row-state={row.state === "same" ? undefined : row.state}
                // biome-ignore lint/suspicious/noArrayIndexKey: a row has no id; its place is it.
                key={index}
                onKeyDown={
                  canMark
                    ? (event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.preventDefault();
                        mark(
                          event.shiftKey && marked ? marked.from : index,
                          index,
                        );
                      }
                    : undefined
                }
                onPointerDown={
                  canMark
                    ? (event) => {
                        byMouse.current = event.pointerType === "mouse";
                        if (event.button !== 0 || !byMouse.current) return;
                        const start =
                          event.shiftKey && marked ? marked.from : index;
                        onStart?.();
                        setDragged({ start, end: index });
                      }
                    : undefined
                }
                onPointerEnter={
                  canMark
                    ? () =>
                        setDragged((now) =>
                          now ? { ...now, end: index } : now,
                        )
                    : undefined
                }
                // A finger scrolls the page; only its tap marks the row.
                onClick={
                  canMark
                    ? () => {
                        if (!byMouse.current) mark(index, index);
                      }
                    : undefined
                }
                tabIndex={canMark ? 0 : undefined}
              >
                {row.cells.map((cell, cellIndex) => (
                  <td
                    className="min-h-[41px] px-4 py-2.5 align-middle leading-4 max-sm:px-3"
                    // biome-ignore lint/suspicious/noArrayIndexKey: a cell is its column.
                    key={cellIndex}
                  >
                    {off && cellIndex === 0 ? (
                      <span className="sr-only">{t("Leaves:")} </span>
                    ) : row.state === "added" && cellIndex === 0 ? (
                      <span className="sr-only">{t("New:")} </span>
                    ) : null}
                    <Cell off={off} text={cell} />
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {frame ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 rounded-[8px] border-(--status-info) border-2 bg-(--tint-info)"
          data-slot="marked-rows"
          style={{ top: frame.top, height: frame.height }}
        />
      ) : null}
    </div>
  );
}
