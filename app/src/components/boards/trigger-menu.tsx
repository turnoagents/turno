/**
 * "Adicionar gatilho" (Figma Quadros 09): the dashed card opens a searchable list of what can start
 * the flow. The everyday ones come first; the other services wait behind "More triggers".
 */
import type { TriggerCatalogEntry } from "@openbot/shared/automations";
import {
  IconCheck,
  IconChecklist,
  IconChevronRight,
  IconCircle,
  IconClock,
  IconPlayerPlay,
  IconPlus,
  IconSearch,
} from "@tabler/icons-react";
import {
  type ComponentType,
  type KeyboardEvent,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

type Icon = ComponentType<{ className?: string }>;

/** GitHub's own mark (Octicons `mark-github-16`, MIT). */
export function GitHubMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      className={className}
      fill="currentColor"
      viewBox="0 0 16 16"
    >
      <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
    </svg>
  );
}

/** The first rows, in the words a person uses; the catalog's labels name everything else. */
const FIRST: { type: string; label: string; hint?: string; icon: Icon }[] = [
  {
    type: "task.status_changed",
    label: "A task changes status",
    hint: "Choose the project and the statuses",
    icon: IconCircle,
  },
  { type: "task.created", label: "A task is created", icon: IconChecklist },
  {
    type: "approval.requested",
    label: "An approval request arrives",
    icon: IconCheck,
  },
  { type: "schedule", label: "At a set time", icon: IconClock },
  { type: "manual", label: "Only when I say so", icon: IconPlayerPlay },
];

/** The name of a trigger everywhere on the board: the everyday words, or the catalog's. */
export const triggerLabel = (entry: { type: string; labelKey: string }) =>
  FIRST.find((row) => row.type === entry.type)?.label ?? entry.labelKey;

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

export function AddTriggerMenu({
  catalog,
  iconOf,
  onChoose,
}: {
  catalog: readonly TriggerCatalogEntry[];
  /** The mark of a trigger outside the first rows. */
  iconOf: (type: string) => Icon;
  onChoose: (type: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [more, setMore] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  const offered = new Set(catalog.map((entry) => entry.type as string));
  const first = FIRST.filter((row) => offered.has(row.type)).map((row) => ({
    ...row,
    label: t(row.label),
    hint: row.hint ? t(row.hint) : undefined,
  }));
  const rest = catalog
    .filter((entry) => !FIRST.some((row) => row.type === entry.type))
    .map((entry) => ({
      type: entry.type as string,
      label: t(entry.labelKey),
      hint: undefined,
      icon: entry.type === "github" ? GitHubMark : iconOf(entry.type),
    }))
    // GitHub is the one service the frame shows before "More triggers".
    .sort((a, b) => Number(b.type === "github") - Number(a.type === "github"));
  const asked = plain(query.trim());
  const found = asked
    ? [...first, ...rest].filter((row) => plain(row.label).includes(asked))
    : null;
  const github = rest.filter((row) => row.type === "github");
  const below = found ? [] : more ? rest : github;

  const choose = (type: string) => {
    setOpen(false);
    onChoose(type);
  };
  // The arrows walk the rows from the search field on, as in any menu.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [
      ...(list.current?.querySelectorAll<HTMLElement>("button") ?? []),
    ];
    if (rows.length === 0) return;
    event.preventDefault();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    rows[(at + step + rows.length) % rows.length]?.focus();
  };
  const row = (item: {
    type: string;
    label: string;
    hint?: string;
    icon: Icon;
  }) => (
    <button
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg px-2 text-left outline-none hover:bg-(--bg-selected) focus-visible:bg-(--bg-selected)",
        item.hint ? "min-h-11" : "min-h-[34px]",
      )}
      key={item.type}
      onClick={() => choose(item.type)}
      type="button"
    >
      <span className="grid size-[26px] shrink-0 place-items-center rounded-md bg-(--bg-muted) text-(--text-strong)">
        <item.icon className="size-3.5" />
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium text-(--text-strong) text-[13px] leading-4">
          {item.label}
        </span>
        {item.hint ? (
          <span className="mt-px block truncate text-(--text-muted) text-[12px] leading-[15px]">
            {item.hint}
          </span>
        ) : null}
      </span>
    </button>
  );

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setQuery("");
          setMore(false);
        }
      }}
      open={open}
    >
      <PopoverTrigger
        render={
          <button
            className="nodrag nopan flex size-full flex-col items-center justify-center rounded-xl px-5 text-center outline-none focus-visible:ring-2 focus-visible:ring-(--border-focus)"
            type="button"
          />
        }
      >
        <AddTriggerFace />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="nodrag nopan nowheel w-[340px] max-w-[calc(100vw-24px)] gap-0 rounded-xl border border-(--border-default) bg-(--bg-surface) p-0 shadow-[0_8px_24px_#0000001f] ring-0"
        data-slot="trigger-menu"
        onKeyDown={onKeyDown}
        side="right"
        sideOffset={16}
      >
        <label className="mt-[7px] flex h-10 items-center gap-2 px-3">
          <IconSearch
            aria-hidden
            className="size-[15px] shrink-0 text-(--text-muted)"
          />
          <input
            aria-label={t("Search triggers")}
            className="min-w-0 flex-1 bg-transparent text-(--text-strong) text-[13px] outline-none placeholder:text-(--text-faint)"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && found?.[0]) choose(found[0].type);
            }}
            placeholder={t("Search triggers")}
            value={query}
          />
        </label>
        <div
          className="max-h-[min(360px,50vh)] overflow-y-auto border-(--border-default) border-t pb-[7px]"
          ref={list}
        >
          {found ? (
            <div className="px-1.5 pt-px">
              {found.length > 0 ? (
                found.map(row)
              ) : (
                <p className="px-2 py-3 text-(--text-muted) text-[13px]">
                  {t("No trigger with that name.")}
                </p>
              )}
            </div>
          ) : (
            <>
              <div className="px-1.5 pt-px">{first.map(row)}</div>
              {rest.length > 0 ? (
                <div className="mt-px border-(--border-default) border-t px-1.5 pt-px">
                  {below.map(row)}
                  {!more && rest.length > github.length ? (
                    <button
                      className="flex min-h-[34px] w-full items-center gap-2.5 rounded-lg px-2 text-left outline-none hover:bg-(--bg-selected) focus-visible:bg-(--bg-selected)"
                      onClick={() => setMore(true)}
                      type="button"
                    >
                      <span className="grid size-[26px] shrink-0 place-items-center rounded-md bg-(--bg-muted) text-(--text-strong)">
                        <IconChevronRight className="size-3.5" />
                      </span>
                      <span className="font-medium text-(--text-strong) text-[13px]">
                        {t("More triggers")}
                      </span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The empty card's face, alone on a board the person can only read. */
export function AddTriggerFace() {
  const { t } = useTranslation();
  return (
    <>
      <span className="grid size-10 place-items-center rounded-[10px] bg-(--bg-muted) text-(--text-strong)">
        <IconPlus className="size-5" />
      </span>
      <span className="mt-2.5 block font-semibold text-(--text-strong) text-[15px] leading-[18px]">
        {t("Add trigger")}
      </span>
      <span className="mt-2.5 block text-(--text-muted) text-[13px] leading-4">
        {t("Choose what makes this flow start.")}
      </span>
    </>
  );
}
