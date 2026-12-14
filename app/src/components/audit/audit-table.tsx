import {
  IconArrowDown,
  IconArrowUp,
  IconCirclePlus,
  IconSearch,
} from "@tabler/icons-react";
import {
  type ColumnDef,
  type ColumnFiltersState,
  columnFilteringFeature,
  createFilteredRowModel,
  createSortedRowModel,
  globalFilteringFeature,
  rowSortingFeature,
  type SortingState,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import type * as React from "react";
import { useMemo, useState } from "react";
import { PageEmpty } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useIsMobile } from "@/hooks/use-mobile";
import i18n from "@/i18n";
import { type AuditOutcome, outcomeOf } from "@/lib/audit/outcome";
import { cn } from "@/lib/utils";
import {
  type AuditEvent,
  botText,
  DecisionCell,
  OUTCOME_MARK,
  OUTCOME_ROW,
  searchTextOf,
  startedByText,
  WhatCell,
  WhenCell,
  WhoCell,
  whatText,
} from "./audit-cells";

/**
 * The audit log as a table: newest first, sortable by time, searchable across everything a row
 * shows. Sorting and search act on the events already loaded; the saved views above it are what
 * ask the server for a different set.
 */
const features = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
});

type NameFor = (botId: string) => string;

/** Only the hidden `search` column takes part in search; it holds every visible word of the row. */
const SEARCHABLE = new Set(["search"]);

/**
 * Columns that exist to be searched or filtered by and are not drawn as columns of their own. Who
 * started a row is drawn under its Bot (`WhoCell`), and still has a column for the Started by filter.
 */
const UNDRAWN = new Set(["search", "startedBy"]);

const INITIAL_SORT: SortingState = [{ id: "when", desc: true }];

const OUTCOME_LABEL: Record<AuditOutcome, string> = {
  allowed: i18n.t("Allowed"),
  refused: i18n.t("Blocked"),
  "did-not-happen": i18n.t("Did not happen"),
};

/**
 * The columns a toolbar button narrows by, each matching any of the values ticked. Like search, they
 * act on the rows already loaded.
 */
const FACETS = [
  { id: "mark", title: "Outcome" },
  { id: "bot", title: "Agent" },
  { id: "startedBy", title: "Started by" },
] as const;

export function AuditTable({
  card = false,
  deploymentName = "this deployment",
  events,
  footer,
  moreToLoad = false,
  nameFor,
  query,
  rowAction,
  storedNames = false,
  toolbar,
}: {
  /**
   * Draw the table inside its own bordered card, with the toolbar left above it: the new Settings
   * pages put the search and the chips on the page and the rows in a card, as the design draws it
   * (#358). Without it, the page that owns the card keeps the table's height and its sticky toolbar.
   */
  card?: boolean;
  /** What OpenBot itself is called in a row it started: "this deployment" in Admin. */
  deploymentName?: string;
  events: AuditEvent[];
  /** Drawn under the last row, inside the scroll: where older events are asked for. */
  footer?: React.ReactNode;
  /** Whether the server has older events than `events`, so the count says these are the newest. */
  moreToLoad?: boolean;
  nameFor: NameFor;
  query: string;
  /** Whether a row's What shows the trail's stored name on hover: Admin's, not a person's. */
  storedNames?: boolean;
  /** Drawn under a row's Decision: Admin's "Why?" on the rows a control decided. */
  rowAction?: (event: AuditEvent) => React.ReactNode;
  /**
   * Drawn above the table, given how many rows it shows ("3 events", "1 of 3 events", "Newest 50
   * events" while older ones are still to load) and the filter buttons to place beside the search.
   * It stays put; only the rows under it scroll.
   */
  toolbar: (parts: {
    count: string;
    filters: React.ReactNode;
  }) => React.ReactNode;
}) {
  const [sorting, setSorting] = useState<SortingState>(INITIAL_SORT);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const columns = useMemo(
    () => auditColumns(nameFor, storedNames, deploymentName, rowAction),
    [nameFor, storedNames, deploymentName, rowAction],
  );
  const table = useTable({
    features,
    columns,
    data: events,
    getRowId: (event) => event.id,
    state: { sorting, globalFilter: query, columnFilters },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    enableSortingRemoval: false,
    globalFilterFn: (row, _columnId, value: string) =>
      row
        .getValue<string>("search")
        .includes(String(value).trim().toLowerCase()),
    getColumnCanGlobalFilter: (column) => SEARCHABLE.has(column.id),
  });
  const rows = table.getRowModel().rows;
  const phone = useIsMobile();
  /*
   * On a phone the design turns each event into a card: when, what and who on two lines, then the
   * decision with its dot. A four-column table at 390 px only scrolled sideways and cut Decision
   * off, which is the column somebody opens the page for (#358).
   */
  const phoneRows = phone ? (
    <div className="overflow-hidden rounded-lg border border-border bg-card dark:border-transparent">
      {rows.map((row) => {
        const outcome = outcomeOf(row.original);
        return (
          <div
            className={cn(
              "flex flex-col gap-1 border-border border-b p-4 last:border-b-0",
              OUTCOME_ROW[outcome],
            )}
            data-outcome={outcome}
            key={row.id}
          >
            <div className="flex flex-wrap items-baseline gap-x-2 font-medium text-sm">
              <WhenCell event={row.original} />
            </div>
            <span className="text-muted-foreground text-xs">
              {i18n.t("What")} {whatText(row.original, storedNames)}
              {" · "}
              {i18n.t("Agent")} {botText(row.original, nameFor) || "—"}
            </span>
            <div className="mt-1 flex items-start gap-2 text-sm">
              <span
                className={cn(
                  "mt-1.5 size-2 shrink-0 rounded-full",
                  OUTCOME_MARK[outcome],
                )}
              />
              <div className="min-w-0">
                <DecisionCell event={row.original} storedNames={storedNames} />
              </div>
            </div>
            {rowAction ? (
              <div className="self-start">{rowAction(row.original)}</div>
            ) : null}
          </div>
        );
      })}
      {rows.length === 0 ? (
        <div className="p-4">
          <PageEmpty icon={IconSearch} title={i18n.t("No matches")}>
            {i18n.t("No events match this filter yet.")}
          </PageEmpty>
        </div>
      ) : null}
      {footer && rows.length > 0 ? <div className="p-3">{footer}</div> : null}
    </div>
  ) : null;
  const tableAndEmpty = phone ? null : (
    <>
      <Table
        containerClassName={
          rows.length > 0 && !card ? "min-h-0 flex-1" : undefined
        }
      >
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow className="hover:bg-transparent" key={group.id}>
              {group.headers
                .filter((header) => !UNDRAWN.has(header.column.id))
                .map((header) => (
                  <TableHead
                    className={cn(
                      header.column.id === "mark" && "w-8 pr-0 pl-4",
                    )}
                    key={header.id}
                  >
                    {header.isPlaceholder ? null : (
                      <table.FlexRender header={header} />
                    )}
                  </TableHead>
                ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const outcome = outcomeOf(row.original);
            return (
              <TableRow
                className={OUTCOME_ROW[outcome]}
                data-outcome={outcome}
                key={row.id}
              >
                {row
                  .getAllCells()
                  .filter((cell) => !UNDRAWN.has(cell.column.id))
                  .map((cell) => (
                    <TableCell
                      className={cn(
                        cell.column.id === "mark" && "w-8 pr-0 pl-4",
                        cell.column.id === "when" &&
                          "whitespace-nowrap font-mono text-muted-foreground text-xs tabular-nums",
                        // Room for a Bot's name and "Started by a person" on a line each; a longer
                        // name wraps. Without it the column gave way to Decision's longer lines.
                        cell.column.id === "bot" && "min-w-40",
                        // Room for a reason line such as "Stopped by: Bots may not visit social
                        // media sites" on a line or two. Without it the column got what What, whose
                        // longest rows never wrap, left over: about 150px at 1280, and the rule's
                        // name ran to three lines.
                        cell.column.id === "decision" && "min-w-64",
                      )}
                      data-column={cell.column.id}
                      key={cell.id}
                    >
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
              </TableRow>
            );
          })}
          {footer && rows.length > 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell
                className="p-0"
                colSpan={columns.length - UNDRAWN.size}
              >
                {footer}
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
      {events.length > 0 && rows.length === 0 ? (
        <div className="px-4">
          <PageEmpty icon={IconSearch} title={i18n.t("No matches")}>
            {i18n.t("Nothing loaded matches this search and these filters.")}
          </PageEmpty>
          {footer}
        </div>
      ) : null}
    </>
  );

  return (
    <>
      {toolbar({
        count: countLabel(rows.length, events.length, moreToLoad),
        filters: FACETS.map((facet) => {
          const column = table.getColumn(facet.id);
          const selected = (column?.getFilterValue() as string[]) ?? [];
          return (
            <Facet
              key={facet.id}
              onChange={(next) =>
                column?.setFilterValue(next.length > 0 ? next : undefined)
              }
              options={tally(events, (event) =>
                String(column?.accessorFn?.(event, 0) ?? ""),
              )}
              selected={selected}
              title={i18n.t(facet.title)}
            />
          );
        }),
      })}
      {phone ? (
        phoneRows
      ) : card ? (
        <div className="overflow-hidden rounded-lg border border-border bg-card dark:border-transparent">
          {tableAndEmpty}
        </div>
      ) : (
        tableAndEmpty
      )}
    </>
  );
}

/** A row passes when its value is one of those ticked. */
function anyOf(
  row: { getValue: <T>(id: string) => T },
  columnId: string,
  value: string[],
): boolean {
  return value.includes(row.getValue<string>(columnId));
}

/** Each value a column holds across the loaded events, with how many rows have it, most first. */
function tally(
  events: AuditEvent[],
  valueFor: (event: AuditEvent) => string,
): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const event of events) {
    const value = valueFor(event);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** A dashed button that opens a list of a column's values to tick, as in a data table's toolbar. */
function Facet({
  title,
  options,
  selected,
  onChange,
}: {
  title: string;
  options: { value: string; count: number }[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button className="border-dashed" size="sm" variant="outline" />
        }
      >
        <IconCirclePlus />
        {title}
        {selected.length > 0 ? (
          <span className="ml-1 rounded-sm bg-muted px-1 font-normal text-xs">
            {selected.length === 1
              ? selected[0]
              : `${selected.length} selected`}
          </span>
        ) : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-52">
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            checked={selected.includes(option.value)}
            key={option.value}
            onCheckedChange={(next) =>
              onChange(
                next
                  ? [...selected, option.value]
                  : selected.filter((value) => value !== option.value),
              )
            }
          >
            <span className="truncate">{option.value}</span>
            <span className="ml-auto text-muted-foreground text-xs tabular-nums">
              {option.count}
            </span>
          </DropdownMenuCheckboxItem>
        ))}
        {selected.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onChange([])}>
              Clear filter
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * How many rows the table is showing, for the toolbar. While the server has older events than those
 * loaded, the count names them the newest, so it never reads as the size of the whole trail.
 */
function countLabel(
  shown: number,
  loaded: number,
  moreToLoad: boolean,
): string {
  if (moreToLoad) {
    return shown === loaded
      ? i18n.t(
          loaded === 1 ? "Newest {{count}} event" : "Newest {{count}} events",
          { count: loaded },
        )
      : i18n.t(
          loaded === 1
            ? "{{shown}} of the newest {{count}} event"
            : "{{shown}} of the newest {{count}} events",
          { shown, count: loaded },
        );
  }
  return shown === loaded
    ? i18n.t(loaded === 1 ? "{{count}} event" : "{{count}} events", {
        count: loaded,
      })
    : i18n.t(
        loaded === 1
          ? "{{shown}} of {{count}} event"
          : "{{shown}} of {{count}} events",
        { shown, count: loaded },
      );
}

function auditColumns(
  nameFor: NameFor,
  storedNames: boolean,
  deployment: string,
  rowAction?: (event: AuditEvent) => React.ReactNode,
): ColumnDef<typeof features, AuditEvent>[] {
  return [
    {
      id: "mark",
      accessorFn: (event) => OUTCOME_LABEL[outcomeOf(event)],
      filterFn: anyOf,
      header: () => <span className="sr-only">{i18n.t("Outcome")}</span>,
      cell: ({ row }) => (
        <span
          aria-hidden
          className={cn(
            "mt-1 block size-2.5 rounded-[3px]",
            OUTCOME_MARK[outcomeOf(row.original)],
          )}
        />
      ),
      enableSorting: false,
    },
    {
      id: "when",
      accessorFn: (event) => Date.parse(event.createdAt),
      header: ({ column }) => {
        const sorted = column.getIsSorted();
        return (
          <button
            className="-mx-1 inline-flex items-center gap-1 rounded px-1 hover:text-foreground"
            onClick={column.getToggleSortingHandler()}
            type="button"
          >
            {i18n.t("When")}
            {sorted === "asc" ? (
              <IconArrowUp className="size-3.5" />
            ) : (
              <IconArrowDown className="size-3.5" />
            )}
            <span className="sr-only">
              {i18n.t(sorted === "asc" ? ", oldest first" : ", newest first")}
            </span>
          </button>
        );
      },
      cell: ({ row }) => <WhenCell event={row.original} />,
      sortFn: (a, b, id) => a.getValue<number>(id) - b.getValue<number>(id),
    },
    {
      id: "what",
      accessorFn: (event) => whatText(event),
      header: i18n.t("What"),
      cell: ({ row }) => (
        <WhatCell event={row.original} storedName={storedNames} />
      ),
      enableSorting: false,
    },
    {
      id: "bot",
      accessorFn: (event) => botText(event, nameFor) || i18n.t("None"),
      filterFn: anyOf,
      header: i18n.t("Agent"),
      cell: ({ row }) => (
        <WhoCell
          deployment={deployment}
          event={row.original}
          nameFor={nameFor}
        />
      ),
      enableSorting: false,
    },
    {
      id: "startedBy",
      accessorFn: (event) => startedByText(event, nameFor, deployment),
      filterFn: anyOf,
      header: () => null,
      cell: () => null,
      enableSorting: false,
    },
    {
      id: "decision",
      header: i18n.t("Decision"),
      cell: ({ row }) => (
        <>
          <DecisionCell event={row.original} storedNames={storedNames} />
          {rowAction?.(row.original)}
        </>
      ),
      enableSorting: false,
    },
    {
      id: "search",
      accessorFn: (event) => searchTextOf(event, nameFor, deployment),
      header: () => null,
      cell: () => null,
      enableSorting: false,
    },
  ];
}
