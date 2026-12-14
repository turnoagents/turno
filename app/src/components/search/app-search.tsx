import { IconBrain, IconClock, IconFile } from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { ChannelAvatar } from "@/components/channels/avatar";
import { ProjectIconMark } from "@/components/projects/project-icon";
import {
  flatten,
  type SearchHit,
  type SearchTab,
  searchEverything,
  shortDate,
} from "@/components/search/search-model";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  channelListQueryOptions,
  channelSearchQueryOptions,
} from "@/lib/channels/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { icons } from "@/lib/icons";
import { projectListQueryOptions } from "@/lib/projects/queries";
import { globalSearchQueryOptions } from "@/lib/search/queries";
import { cn } from "@/lib/utils";

/**
 * The window "Buscar" opens (CEO, 15/11): agents, conversations and projects in one place, with tabs
 * to narrow it. It is a combobox in the plain sense — the input keeps focus and the arrow keys move a
 * highlight through the list — so a person never leaves the field to pick something.
 *
 *   ↑ ↓   move through the results     ↵   open the highlighted one
 *   Tab   next tab (Shift+Tab, back)   Esc close
 *
 * The body is only mounted while the window is open, so every opening starts empty, on "All", with
 * the first result highlighted, and nothing is kept from the last time.
 */
export function SearchDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="top-[14svh] max-h-[72svh] max-w-[620px] -translate-y-0 gap-0 overflow-hidden p-0 max-md:top-[8svh]"
        data-testid="app-search"
        showCloseButton={false}
      >
        {/* The window has a name for a screen reader; the field says the same to the eye. */}
        <DialogTitle className="sr-only">{t("Search")}</DialogTitle>
        <SearchBody onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

const TABS: Array<{ id: SearchTab; label: string }> = [
  { id: "all", label: "All" },
  { id: "agents", label: "Agents" },
  { id: "channels", label: "Conversations" },
  { id: "messages", label: "Messages" },
  { id: "files", label: "Files" },
  { id: "routines", label: "Routines" },
  { id: "memories", label: "Memories" },
  { id: "projects", label: "Projects" },
];

function SearchBody({ onDone }: { onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [messageQuery, setMessageQuery] = useState("");
  const [tab, setTab] = useState<SearchTab>("all");
  const [active, setActive] = useState(0);
  const listId = useId();
  const optionId = (index: number) => `${listId}-option-${index}`;
  const activeRef = useRef<HTMLButtonElement | null>(null);

  const agents = useQuery(agentListQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const messageSearch = useQuery(channelSearchQueryOptions(messageQuery));
  const globalSearch = useQuery(globalSearchQueryOptions(messageQuery));
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const projectsOn = capabilities.data?.projects === true;
  const projects = useQuery({
    ...projectListQueryOptions(),
    enabled: projectsOn,
  });

  const tabs = projectsOn
    ? TABS
    : TABS.filter((entry) => entry.id !== "projects");
  useEffect(() => {
    const timer = window.setTimeout(() => setMessageQuery(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  const results = useMemo(
    () =>
      searchEverything({
        query,
        tab,
        agents: agents.data ?? [],
        channels: channels.data ?? [],
        serverChannels: globalSearch.data?.channels ?? [],
        messages: messageSearch.data?.results ?? [],
        files: globalSearch.data?.files ?? [],
        routines: globalSearch.data?.routines ?? [],
        memories: globalSearch.data?.memories ?? [],
        projects: projectsOn ? (projects.data ?? []) : [],
      }),
    [
      query,
      tab,
      agents.data,
      channels.data,
      globalSearch.data,
      messageSearch.data,
      projects.data,
      projectsOn,
    ],
  );
  const hits = flatten(results);
  const current = Math.min(active, Math.max(hits.length - 1, 0));

  // Typing or changing tab starts at the top again: the best match is the first row.
  // biome-ignore lint/correctness/useExhaustiveDependencies: both are the trigger.
  useEffect(() => {
    setActive(0);
  }, [query, tab]);
  // The highlighted row stays in view as the arrows walk past the edge of the list.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the index is the trigger.
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [current]);

  const go = (hit: SearchHit | undefined) => {
    if (!hit) return;
    onDone();
    void navigate(hit.to);
  };

  const cycle = (by: number) => {
    const at = tabs.findIndex((entry) => entry.id === tab);
    const next = tabs[(at + by + tabs.length) % tabs.length];
    if (next) setTab(next.id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(hits.length === 0 ? 0 : (current + 1) % hits.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(
        hits.length === 0 ? 0 : (current - 1 + hits.length) % hits.length,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      go(hits[current]);
    } else if (event.key === "Tab") {
      // Tab filters, as the footer says: the field is the only thing here, so there is nowhere else to go.
      event.preventDefault();
      cycle(event.shiftKey ? -1 : 1);
    }
  };

  const loading =
    agents.isPending ||
    channels.isPending ||
    (query.trim().length > 0 &&
      (messageSearch.isFetching || globalSearch.isFetching));
  let index = -1;
  const section = (label: string, group: SearchHit[]) => {
    if (group.length === 0) return null;
    const headingId = `${listId}-${label}`;
    return (
      // biome-ignore lint/a11y/useSemanticElements: a listbox's groups are role="group"; a <fieldset> is a form control.
      <div aria-labelledby={headingId} role="group">
        <div
          className="flex items-center justify-between px-4 pt-3 pb-1.5 text-(length:--app-text-label) font-medium text-(--app-label)"
          id={headingId}
        >
          <span>{label}</span>
          <span className="tabular-nums">{group.length}</span>
        </div>
        {group.map((hit) => {
          index += 1;
          const mine = index;
          const selected = mine === current;
          return (
            <button
              aria-selected={selected}
              className={cn(
                "flex w-full min-w-0 items-center gap-2.5 px-4 py-2 text-left text-(length:--app-text-row) outline-none",
                selected
                  ? "bg-(--app-active) text-foreground"
                  : "hover:bg-(--app-hover)",
              )}
              data-testid="app-search-result"
              id={optionId(mine)}
              key={hit.id}
              onClick={() => go(hit)}
              onMouseMove={() => setActive(mine)}
              ref={selected ? activeRef : undefined}
              role="option"
              tabIndex={-1}
              type="button"
            >
              <HitMark hit={hit} agents={agents.data} />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-start gap-2">
                  {/* The title wraps rather than being cut, especially at 390. */}
                  <span className="min-w-0 flex-1 break-words font-medium">
                    {hit.name}
                  </span>
                  {(hit.kind === "message" ||
                    hit.kind === "file" ||
                    hit.kind === "memory") &&
                  hit.createdAt ? (
                    <span className="shrink-0 pt-0.5 text-(--app-faint) text-[11px] tabular-nums">
                      {shortDate(
                        hit.createdAt,
                        i18n.resolvedLanguage ?? "pt-BR",
                        t("yesterday"),
                      )}
                    </span>
                  ) : null}
                </span>
                {hit.kind === "message" && hit.snippet ? (
                  <span className="block truncate text-(--app-faint)">
                    <MessageSnippet snippet={hit.snippet} />
                  </span>
                ) : hit.subtitle ? (
                  <span
                    className={cn(
                      "text-(--app-faint)",
                      hit.kind === "file" ||
                        hit.kind === "routine" ||
                        hit.kind === "memory"
                        ? "block truncate text-[12px]"
                        : "ml-2",
                    )}
                  >
                    {hit.subtitle}
                  </span>
                ) : null}
              </span>
              {selected ? (
                <span
                  aria-hidden
                  className="shrink-0 text-(--app-faint) text-xs"
                >
                  ↵
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2 border-b border-(--app-line) px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <icons.action.search
            aria-hidden
            className="size-4 shrink-0 text-(--icon-ink)"
          />
          <input
            aria-activedescendant={
              hits.length > 0 ? optionId(current) : undefined
            }
            aria-autocomplete="list"
            aria-controls={listId}
            aria-expanded
            aria-label={t(
              "Search agents, conversations, files, routines and memories",
            )}
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-(--app-faint)"
            data-testid="app-search-input"
            maxLength={200}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t("Search")}
            role="combobox"
            spellCheck={false}
            type="text"
            value={query}
          />
        </div>
        <div
          aria-label={t("Filter")}
          className="flex w-full min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          role="tablist"
        >
          {tabs.map((entry) => (
            <button
              aria-selected={tab === entry.id}
              className={cn(
                "shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-[12px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring max-md:px-1.5 max-md:text-[11px]",
                tab === entry.id
                  ? "bg-(--app-active) font-medium text-foreground"
                  : "text-(--app-faint) hover:bg-(--app-hover) hover:text-foreground",
              )}
              key={entry.id}
              onClick={() => setTab(entry.id)}
              role="tab"
              tabIndex={-1}
              type="button"
            >
              {t(entry.label)}
            </button>
          ))}
        </div>
      </div>
      <div
        className="min-h-[120px] flex-1 overflow-y-auto pb-1.5"
        id={listId}
        role="listbox"
      >
        {section(t("Agents"), results.agents)}
        {section(t("Conversations"), results.channels)}
        {section(t("Messages"), results.messages)}
        {section(t("Files"), results.files)}
        {section(t("Routines"), results.routines)}
        {section(t("Memories"), results.memories)}
        {section(t("Projects"), results.projects)}
        {hits.length === 0 ? (
          <p
            className="px-4 py-8 text-center text-(--app-faint) text-[13px]"
            role="status"
          >
            {loading
              ? ""
              : query.trim()
                ? t("No results for “{{query}}”", { query: query.trim() })
                : t("Nothing here yet.")}
          </p>
        ) : null}
      </div>
      {/* The count is for a screen reader; the sighted see the list. */}
      <p aria-live="polite" className="sr-only">
        {t("{{count}} results", { count: hits.length })}
      </p>
      <div className="flex items-center gap-4 border-t border-(--app-line) px-4 py-2 text-(--app-faint) text-[11px] max-md:hidden">
        <Hint keys="↑ ↓" label={t("Navigate")} />
        <Hint keys="↵" label={t("Open")} />
        <Hint keys="⇥" label={t("Filter")} />
        <Hint keys="Esc" label={t("Close")} />
      </div>
    </div>
  );
}

/** The server's `[[ ]]` markers are text, not HTML; mark the matched words here. */
function MessageSnippet({ snippet }: { snippet: string }) {
  const parts = snippet.split(/(\[\[.*?\]\])/g);
  let occurrence = 0;
  return (
    <>
      {parts.map((part) => {
        const key = `${occurrence++}:${part}`;
        return part.startsWith("[[") && part.endsWith("]]") ? (
          <mark
            className="rounded-sm bg-amber-200/70 px-0.5 text-foreground dark:bg-amber-400/30"
            key={key}
          >
            {part.slice(2, -2)}
          </mark>
        ) : (
          <span key={key}>{part}</span>
        );
      })}
    </>
  );
}

function Hint({ keys, label }: { keys: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <kbd className="rounded border border-(--app-line) px-1 py-px font-sans text-[10px]">
        {keys}
      </kbd>
      {label}
    </span>
  );
}

/** The face of a Bot, the glyph of a conversation or the icon a project chose. */
function HitMark({
  hit,
  agents,
}: {
  hit: SearchHit;
  agents: readonly import("@/lib/agents/queries").AgentProfile[] | undefined;
}) {
  if (hit.kind === "project") {
    return (
      <ProjectIconMark
        className="size-5 shrink-0 text-(--icon-ink)"
        icon={hit.icon ?? null}
      />
    );
  }
  if (hit.kind === "file") {
    return (
      <IconFile aria-hidden className="size-5 shrink-0 text-(--icon-ink)" />
    );
  }
  if (hit.kind === "routine") {
    return (
      <IconClock aria-hidden className="size-5 shrink-0 text-(--icon-ink)" />
    );
  }
  if (hit.kind === "memory") {
    return (
      <IconBrain aria-hidden className="size-5 shrink-0 text-(--icon-ink)" />
    );
  }
  if (hit.kind === "message") {
    const participants = hit.participantIds ?? [];
    if (participants.length > 0) {
      return (
        <span aria-hidden className="contents">
          <ChannelAvatar participantIds={participants} size={22} />
        </span>
      );
    }
  }
  if (hit.kind === "agent") {
    const agent = agents?.find((candidate) => candidate.id === hit.agentId);
    if (agent) {
      return (
        <span aria-hidden className="contents">
          <AbstractAvatar
            imageUrl={agent.avatarImageUrl}
            name={agent.name}
            seed={agent.avatarSeed}
            size={22}
            state="idle"
          />
        </span>
      );
    }
  }
  return (
    <icons.sidebar.chats
      aria-hidden
      className="size-5 shrink-0 text-(--icon-ink)"
    />
  );
}
