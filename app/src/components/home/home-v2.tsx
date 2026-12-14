import { IconChevronDown, IconChevronUp } from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  useWaitingHome,
  type WaitingHomeEntry,
  WaitingHomeRow,
} from "@/components/approvals/waiting";
import { ChannelAvatar } from "@/components/channels/avatar";
import { useBusinessLink } from "@/components/edition/business-link";
import { openTeamFeatures } from "@/components/edition/team-features-dialog";
import {
  ReadySidePanel,
  WaitingSidePanel,
  WorkingRing,
  WorkingSidePanel,
} from "@/components/home/home-side-panels";
import { Button } from "@/components/ui/button";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { homeGreeting } from "@/lib/auth/greeting";
import type { AuthenticatedUser } from "@/lib/auth/queries";
import { browserTimezone, calendarQueryOptions } from "@/lib/calendar/queries";
import type { CalendarItem } from "@/lib/calendar/types";
import { untitledLine } from "@/lib/channels/label";
import {
  type ChannelSummary,
  channelListQueryOptions,
} from "@/lib/channels/queries";
import { type BotTask, taskListQueryOptions } from "@/lib/tasks/queries";
import { cn } from "@/lib/utils";

/*
 * INÍCIO v2 (Figma "Início v2", section 198:54397, approved by the CEO 05/12; frames 1 "dia cheio"
 * 198:54399, 2 "dia tranquilo" 198:55611, 3 "janela menor" 198:56413, dark 233:405698, en 233:411288).
 *
 * The rules from the board's notes (198:59035), in the order the code follows them:
 *  1. On a computer the page does not scroll: the opening and the box stay on top and the grid takes
 *     the rest. Only "Esperando você" (and "Hoje" in a short window) scroll inside, with a fade.
 *  2. Shrinking order: Business goes first, then "Prontos" drops to one row, then "Hoje" scrolls.
 *     "Esperando você" never shows fewer than two rows. A narrow area becomes one column.
 *  3. The sentence in two layers: what needs the person, then the context.
 *  4. Business is a strip under both columns, personal edition only, "Agora não" for 30 days.
 *  5. Data: requests are approvals and questions; Hoje is the app's calendar; Prontos are tasks in
 *     review or done in the last 24 h; Trabalhando are busy conversations with their summary.
 * A block with nothing in it is not drawn (frame 2): an empty panel says nothing the sentence
 * above it has not already said.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Today's window in the browser's own day, for the calendar read. */
function todayWindow(now = new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  end.setMilliseconds(-1);
  return { start, end };
}

export function useHomeToday() {
  const { start, end } = todayWindow();
  return useQuery(
    calendarQueryOptions(
      start.toISOString(),
      end.toISOString(),
      browserTimezone(),
    ),
  );
}

/** Tasks in review, or marked done in the last 24 hours: "Prontos para você ver". */
export function readyTasks(
  tasks: BotTask[] | undefined,
  now = Date.now(),
  window = DAY_MS,
) {
  return (tasks ?? [])
    .filter((task) => {
      if (task.status === "ready_for_review") return true;
      if (task.status !== "resolved") return false;
      const at = Date.parse(task.resolvedAt ?? task.updatedAt);
      return Number.isFinite(at) && now - at <= window;
    })
    .sort(
      (a, b) =>
        Date.parse(b.resolvedAt ?? b.updatedAt) -
        Date.parse(a.resolvedAt ?? a.updatedAt),
    );
}

/**
 * What happened or will happen today. A routine that is switched off keeps its hour on the
 * calendar, drawn as paused; on Home it would read "at 18:00 the routine runs", which is not true.
 */
export function todaysPlan(items: CalendarItem[] | undefined): CalendarItem[] {
  return (items ?? []).filter(
    (item) =>
      !(
        item.kind === "routine" &&
        item.status === "scheduled" &&
        (item.paused || item.routine?.enabled === false)
      ),
  );
}

/** The routine firings of today that failed, newest first, one per routine. */
export function failedRoutines(items: CalendarItem[] | undefined) {
  const seen = new Set<string>();
  const out: CalendarItem[] = [];
  for (const item of items ?? []) {
    if (item.kind !== "run" || item.status !== "failed") continue;
    const key = item.routine?.id ?? item.title;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * A translated sentence with some of its values drawn as nodes. The values are handed to i18n as
 * markers, so each language keeps its own word order, and the markers are swapped for the nodes.
 */
function rich(text: string, nodes: Record<string, ReactNode>): ReactNode {
  const parts = text.split(/⟦(\w+)⟧/);
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed sentence.
      <Fragment key={index}>{nodes[part] ?? null}</Fragment>
    ) : (
      part
    ),
  );
}
const mark = (key: string) => `⟦${key}⟧`;

function Strong({ children }: { children: ReactNode }) {
  return <span className="font-medium text-(--text-strong)">{children}</span>;
}

/** "Pixel e Ledger", "Pixel, Ledger e mais 2", each name in weight, the joiners not. */
function NameList({ names }: { names: string[] }) {
  const { t, i18n } = useTranslation();
  const shown = names.slice(0, 2);
  const rest = names.length - shown.length;
  if (rest > 0)
    return (
      <>
        {rich(
          t("{{first}}, {{second}} and {{count}} more", {
            first: mark("a"),
            second: mark("b"),
            count: rest,
          }),
          { a: <Strong>{shown[0]}</Strong>, b: <Strong>{shown[1]}</Strong> },
        )}
      </>
    );
  const parts = new Intl.ListFormat(i18n.language, {
    type: "conjunction",
  }).formatToParts(shown);
  return (
    <>
      {parts.map((part, index) =>
        part.type === "element" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list.
          <Strong key={index}>{part.value}</Strong>
        ) : (
          part.value
        ),
      )}
    </>
  );
}

function clock(iso: string, language: string) {
  return new Intl.DateTimeFormat(language, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

/**
 * The opening (Figma 198:54967): the date, the greeting with the first name, and the two-layer
 * sentence. Line 1 says what needs the person; line 2 what happened and what comes next.
 */
export function HomeOpening({
  user,
  waiting,
  failed,
  ready,
  today,
}: {
  user: AuthenticatedUser | null | undefined;
  waiting: number;
  failed: CalendarItem[];
  ready: BotTask[];
  today: CalendarItem[];
}) {
  const { t, i18n } = useTranslation();
  const agents = useQuery(agentListQueryOptions());
  const now = new Date();
  const date = new Intl.DateTimeFormat(i18n.language, {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(now);
  const name = user?.name?.trim();
  const first =
    name && !user?.needsName && name !== user?.email
      ? name.split(/\s+/)[0]
      : null;
  const greeting = first ? `${homeGreeting(now)}, ${first}` : homeGreeting(now);

  const failedNode =
    failed.length === 1 ? (
      <span className="font-medium text-(--text-danger)">
        {waiting > 0
          ? t("the {{name}} routine failed", { name: failed[0]?.title })
          : t("The {{name}} routine failed", { name: failed[0]?.title })}
      </span>
    ) : failed.length > 1 ? (
      <span className="font-medium text-(--text-danger)">
        {t("{{count}} routines failed", { count: failed.length })}
      </span>
    ) : null;
  const requests =
    waiting === 1
      ? t("{{count}} request is waiting for you", { count: waiting })
      : t("{{count}} requests are waiting for you", { count: waiting });
  const lineOne =
    waiting > 0 && failedNode
      ? rich(
          t("{{requests}} and {{failure}}.", {
            requests,
            failure: mark("f"),
          }),
          { f: failedNode },
        )
      : waiting > 0
        ? `${requests}.`
        : failedNode
          ? rich(`${mark("f")}.`, { f: failedNode })
          : t("All caught up.");

  const byName = new Map(
    (agents.data ?? []).map((agent) => [agent.id, agent.name]),
  );
  const finishers = [
    ...new Set(
      ready
        .map((task) => byName.get(task.agentId))
        .filter((value): value is string => Boolean(value)),
    ),
  ];
  const sentences: ReactNode[] = [];
  if (waiting === 0 && failed.length === 0)
    sentences.push(t("Nothing is waiting for you and nothing failed."));
  if (ready.length === 1 && finishers.length === 1)
    sentences.push(
      rich(
        t("{{name}} finished the task {{task}}.", {
          name: mark("n"),
          task: mark("t"),
        }),
        {
          n: <Strong>{finishers[0]}</Strong>,
          t: <Strong>{ready[0]?.title}</Strong>,
        },
      ),
    );
  else if (ready.length > 0 && finishers.length > 0)
    sentences.push(
      rich(
        t("Since yesterday, {{names}} finished {{tasks}}.", {
          names: mark("n"),
          tasks: mark("t"),
        }),
        {
          n: <NameList names={finishers} />,
          t: (
            <Strong>
              {ready.length === 1
                ? t("{{count}} task", { count: 1 })
                : t("{{count}} tasks", { count: ready.length })}
            </Strong>
          ),
        },
      ),
    );
  const next = today.find(
    (item) =>
      item.start !== null &&
      Date.parse(item.start) > now.getTime() &&
      (item.kind === "task" ||
        (item.kind === "routine" && item.status === "scheduled")),
  );
  if (next?.start)
    sentences.push(
      rich(
        next.kind === "task"
          ? t("At {{time}} the task {{name}} is due.", {
              time: clock(next.start, i18n.language),
              name: mark("x"),
            })
          : t("At {{time}} the {{name}} routine runs.", {
              time: clock(next.start, i18n.language),
              name: mark("x"),
            }),
        { x: <Strong>{next.title}</Strong> },
      ),
    );

  return (
    <div className="flex flex-col gap-1.5" data-testid="home-opening">
      <p className="font-medium text-[13px] text-muted-foreground leading-5 first-letter:uppercase">
        {date}
      </p>
      <h1 className="font-semibold text-(--text-strong) text-[28px] leading-[34px] tracking-[-0.42px] max-sm:text-[24px] max-sm:leading-[30px]">
        {greeting}
      </h1>
      <p
        className="font-semibold text-(--text-strong) text-[15px] leading-[22px] tracking-[-0.075px]"
        data-testid="home-line-one"
      >
        {lineOne}
      </p>
      {sentences.length > 0 ? (
        <p
          className="text-(--text-default) text-[14px] leading-[22px]"
          data-testid="home-line-two"
        >
          {sentences.map((sentence, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed order of sentences.
            <Fragment key={index}>
              {index > 0 ? " " : null}
              {sentence}
            </Fragment>
          ))}
        </p>
      ) : null}
    </div>
  );
}

/** A panel of the grid (Figma 198:55304): 10 px corners, hairline, header 12/10/16. */
function Panel({
  action,
  children,
  className,
  count,
  meta,
  testId,
  title,
  tour,
}: {
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  count?: number;
  meta?: ReactNode;
  testId: string;
  title: string;
  /** The tour stop this panel is, when it is one (#504). */
  tour?: string;
}) {
  const id = `${testId}-heading`;
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-[10px] border border-border bg-(--bg-canvas)",
        className,
      )}
      data-testid={testId}
      data-tour={tour}
    >
      <header className="flex shrink-0 items-center gap-2 px-4 pt-3 pb-2.5">
        <h2
          className="whitespace-nowrap font-semibold text-(--text-strong) text-[15px] leading-[22px] tracking-[-0.075px]"
          id={id}
        >
          {title}
        </h2>
        {count !== undefined ? (
          <span className="rounded-full bg-(--bg-muted) px-1.5 py-px font-medium text-[11px] text-muted-foreground tabular-nums leading-[14px] tracking-[0.22px]">
            {count}
          </span>
        ) : null}
        {meta ? (
          <span className="whitespace-nowrap text-[13px] text-muted-foreground leading-5">
            {meta}
          </span>
        ) : null}
        <span className="flex-1" />
        {action}
      </header>
      {children}
    </section>
  );
}

/** The block's "Ver todos": opens its whole list in the side panel (Figma frames 7, 8 and 9). */
function HeaderButton({
  children,
  onClick,
  testId,
}: {
  children: ReactNode;
  onClick: () => void;
  testId: string;
}) {
  return (
    <button
      className="whitespace-nowrap text-[13px] text-muted-foreground leading-5 hover:text-foreground"
      data-testid={testId}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}

function HeaderLink({ children, to }: { children: ReactNode; to: string }) {
  return (
    <Link
      className="whitespace-nowrap text-[13px] text-muted-foreground leading-5 hover:text-foreground"
      to={to}
    >
      {children}
    </Link>
  );
}

/**
 * A list that scrolls inside its panel, with the fade and the thin bar of the board (Figma
 * 198:55501): the fade shows only while there is more below.
 */
function ScrollList({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const node = ref.current;
    if (!node) return;
    setMore(node.scrollTop + node.clientHeight < node.scrollHeight - 2);
  }, []);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    for (const child of Array.from(node.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [measure]);
  return (
    <div className={cn("relative min-h-0 flex-1", className)}>
      <div
        className="h-full overflow-y-auto overscroll-contain [scrollbar-width:thin]"
        onScroll={measure}
        ref={ref}
      >
        {children}
      </div>
      {more ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-linear-to-b from-transparent to-(--bg-canvas)"
        />
      ) : null}
    </div>
  );
}

/** "Esperando você" (Figma 198:55015). Scrolls inside on a computer; 3 + "Mais N" on a phone. */
export function WaitingPanel({
  phone = false,
  className,
}: {
  phone?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const { entries, error, nothingLoaded, refetch, fetching } =
    useWaitingHome(undefined);
  const [expanded, setExpanded] = useState(false);
  const [side, setSide] = useState(false);
  if (entries.length === 0 && !(error && nothingLoaded)) return null;
  const header = (
    <HeaderButton onClick={() => setSide(true)} testId="home-waiting-see-all">
      {t("See all")}
    </HeaderButton>
  );
  const sidePanel = (
    <WaitingSidePanel
      entries={entries}
      onClose={() => setSide(false)}
      open={side}
    />
  );
  if (error && nothingLoaded)
    return (
      <Panel
        action={header}
        className={className}
        testId="home-waiting-panel"
        title={t("Waiting for you")}
      >
        <div aria-live="polite" className="border-border border-t px-4 py-3">
          <p className="text-muted-foreground text-sm">
            {t("Couldn't load the requests and questions.")}
          </p>
          <Button
            className="mt-2"
            disabled={fetching}
            onClick={() => void refetch()}
            size="sm"
            variant="outline"
          >
            {t("Try again")}
          </Button>
        </div>
      </Panel>
    );
  const rows = (list: WaitingHomeEntry[]) =>
    list.map((entry) => <WaitingHomeRow entry={entry} key={entry.key} />);
  return (
    <Panel
      action={header}
      className={className}
      count={entries.length}
      testId="home-waiting-panel"
      title={t("Waiting for you")}
      tour="approvals"
    >
      {error ? (
        <p className="flex flex-wrap items-center gap-1 border-border border-t px-4 py-2 text-muted-foreground text-sm">
          {t("Couldn't load all the requests and questions.")}
          <Button
            disabled={fetching}
            onClick={() => void refetch()}
            size="sm"
            variant="link"
          >
            {t("Try again")}
          </Button>
        </p>
      ) : null}
      {phone ? (
        <div className="flex flex-col">
          {rows(expanded ? entries : entries.slice(0, 3))}
          {entries.length > 3 ? (
            <div className="flex items-center border-border border-t px-4 py-2">
              <span className="inline-block text-[13px] text-muted-foreground leading-5 first-letter:uppercase">
                {expanded
                  ? null
                  : t("{{count}} more", { count: entries.length - 3 })}
              </span>
              <Button
                aria-expanded={expanded}
                className="ml-auto"
                onClick={() => setExpanded(!expanded)}
                size="sm"
                variant="ghost"
              >
                {expanded ? t("Hide") : t("Show")}
                {expanded ? (
                  <IconChevronUp aria-hidden />
                ) : (
                  <IconChevronDown aria-hidden />
                )}
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <ScrollList>{rows(entries)}</ScrollList>
      )}
      {sidePanel}
    </Panel>
  );
}

/** "Prontos para você ver" (Figma 198:55206): up to three rows, one in a short window. */
export function ReadyPanel({
  tasks,
  className,
}: {
  tasks: BotTask[];
  className?: string;
}) {
  const { t } = useTranslation();
  const agents = useQuery(agentListQueryOptions());
  const all = useQuery(taskListQueryOptions());
  const [side, setSide] = useState(false);
  if (tasks.length === 0) return null;
  const byId = new Map((agents.data ?? []).map((agent) => [agent.id, agent]));
  return (
    <Panel
      action={
        <HeaderButton onClick={() => setSide(true)} testId="home-ready-see-all">
          {t("See everything")}
        </HeaderButton>
      }
      className={className}
      count={tasks.length}
      testId="home-ready-panel"
      title={t("Ready for you to see")}
    >
      <ul className="flex flex-col [@media(max-height:760px)]:[&>li:nth-child(n+2)]:hidden">
        {tasks.slice(0, 3).map((task) => {
          const agent = byId.get(task.agentId);
          const who = agent?.name ?? "";
          const state =
            task.status === "ready_for_review"
              ? t("in review")
              : t("done", { context: "task" });
          return (
            <li
              className="flex min-w-0 items-center gap-3 border-border border-t px-4 py-[11px]"
              key={task.id}
            >
              <AbstractAvatar
                imageUrl={agent?.avatarImageUrl}
                name={who || task.title}
                seed={agent?.avatarSeed || task.agentId}
                size={24}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="truncate font-medium text-(--text-strong) text-[14px] leading-5">
                  {task.title}
                </p>
                <p className="truncate text-[12px] text-muted-foreground leading-4">
                  {who ? `${who} · ${state}` : state}
                </p>
              </div>
              <Button
                render={
                  <Link
                    params={{ channelId: task.channelId }}
                    to="/channel/$channelId"
                  />
                }
                size="sm"
                variant="ghost"
              >
                {t("Open")}
              </Button>
            </li>
          );
        })}
      </ul>
      <ReadySidePanel
        onClose={() => setSide(false)}
        open={side}
        tasks={readyTasks(all.data, Date.now(), 7 * DAY_MS)}
      />
    </Panel>
  );
}

function todayLine(
  item: CalendarItem,
  t: (key: string, options?: { context: string }) => string,
) {
  const kind = item.kind === "task" ? t("Task") : t("Routine");
  const state =
    item.kind === "task"
      ? t("due")
      : item.status === "failed"
        ? t("failed")
        : item.status === "succeeded"
          ? t("done", { context: "routine" })
          : item.status === "running"
            ? t("running")
            : null;
  return [kind, state, item.agent.name].filter(Boolean).join(" · ");
}

/** "Hoje" (Figma 198:55304): the app's calendar for today; scrolls inside in a short window. */
export function TodayPanel({
  items,
  className,
}: {
  items: CalendarItem[];
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  if (items.length === 0) return null;
  const meta = new Intl.DateTimeFormat(i18n.language, {
    weekday: "short",
    day: "numeric",
    month: "short",
  })
    .format(new Date())
    .replace(/\./g, "");
  return (
    <Panel
      action={<HeaderLink to="/calendar">{t("Agenda")}</HeaderLink>}
      className={className}
      meta={meta}
      testId="home-today-panel"
      title={t("Today")}
    >
      <ScrollList>
        <ul className="flex flex-col">
          {items.map((item) => {
            const failed = item.status === "failed";
            const body = (
              <span className="flex min-w-0 items-start gap-3 px-4 py-2.5">
                <span
                  className={cn(
                    "shrink-0 whitespace-nowrap font-medium text-[13px] tabular-nums leading-5",
                    i18n.language.startsWith("en") ? "w-[60px]" : "w-10",
                    failed ? "text-(--text-danger)" : "text-muted-foreground",
                  )}
                >
                  {item.start ? clock(item.start, i18n.language) : "—"}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate font-medium text-(--text-strong) text-[14px] leading-5">
                    {item.title}
                  </span>
                  <span
                    className={cn(
                      "truncate text-[12px] leading-4",
                      failed ? "text-(--text-danger)" : "text-muted-foreground",
                    )}
                  >
                    {todayLine(item, (key, options) =>
                      String(t(key, options as never)),
                    )}
                  </span>
                </span>
              </span>
            );
            return (
              <li className="border-border border-t" key={item.id}>
                {item.href ? (
                  <Link className="block hover:bg-(--bg-hover)" to={item.href}>
                    {body}
                  </Link>
                ) : (
                  body
                )}
              </li>
            );
          })}
        </ul>
      </ScrollList>
    </Panel>
  );
}

/** "Trabalhando agora" (Figma 198:55331): every busy conversation, face in its working ring. */
export function WorkingPanel({
  channels,
  className,
}: {
  channels: ChannelSummary[] | undefined;
  className?: string;
}) {
  const { t } = useTranslation();
  const [side, setSide] = useState(false);
  const working = (channels ?? []).filter((channel) => channel.busy);
  if (working.length === 0) return null;
  return (
    <Panel
      action={
        <HeaderButton
          onClick={() => setSide(true)}
          testId="home-working-see-all"
        >
          {t("Agents")}
        </HeaderButton>
      }
      className={className}
      count={working.length}
      testId="home-working-panel"
      title={t("Working now")}
    >
      <ul className="flex flex-col">
        {working.slice(0, 3).map((channel) => (
          <li className="border-border border-t" key={channel.id}>
            <Link
              className="flex min-w-0 items-center gap-3 px-4 py-2.5 hover:bg-(--bg-hover)"
              params={{ channelId: channel.id }}
              to={
                channel.agentIds.length > 1
                  ? "/group/$channelId"
                  : "/channel/$channelId"
              }
            >
              <WorkingRing>
                <ChannelAvatar
                  participantIds={channel.agentIds}
                  size={24}
                  state="working"
                />
              </WorkingRing>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate font-medium text-(--text-strong) text-[14px] leading-5">
                  {channel.name}
                </span>
                <span className="truncate text-[12px] text-muted-foreground leading-4">
                  {channel.summary ||
                    untitledLine(channel) ||
                    t("New conversation")}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <WorkingSidePanel
        channels={working}
        onClose={() => setSide(false)}
        open={side}
      />
    </Panel>
  );
}

/**
 * The Business strip (Figma 198:59047): under both columns, the person's own agents' faces, the
 * offer in three lines, "Agora não" (30 days) and "Conhecer". The first thing to go in a short
 * window. Personal edition only, through the same rule as before.
 */
export function BusinessStrip({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { visible, dismiss } = useBusinessLink();
  const agents = useQuery({ ...agentListQueryOptions(), enabled: visible });
  if (!visible) return null;
  const faces = (agents.data ?? [])
    .filter((agent) => !agent.systemOwned && !agent.hidden)
    .slice(0, 4);
  return (
    <section
      className={cn(
        "flex shrink-0 items-center gap-3.5 rounded-[10px] bg-(--bg-selected) px-4 py-3",
        className,
      )}
      data-testid="business-link"
    >
      {faces.length > 0 ? (
        <div aria-hidden className="flex shrink-0 -space-x-1.5 max-sm:hidden">
          {faces.map((agent) => (
            <AbstractAvatar
              imageUrl={agent.avatarImageUrl}
              key={agent.id}
              name={agent.name}
              seed={agent.avatarSeed || agent.id}
              size={24}
            />
          ))}
        </div>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <p className="font-medium text-(--text-brand) text-[11px] uppercase leading-[14px] tracking-[0.22px]">
          {t("Turno for Business")}
        </p>
        <p className="font-medium text-(--text-strong) text-[14px] leading-5 sm:truncate">
          {t("The same agents, for the whole team")}
        </p>
        <p className="text-[13px] text-muted-foreground leading-5 max-sm:hidden">
          {t("Shared agents and team approvals, working 24 hours a day.")}
        </p>
      </div>
      <Button onClick={dismiss} size="sm" variant="ghost">
        {t("Not now")}
      </Button>
      <Button onClick={openTeamFeatures} size="sm" variant="secondary">
        {t("Learn more", { context: "business" })}
      </Button>
    </section>
  );
}

/** Everything the opening and the grid read, in one place so both agree. */
export function useHomeV2Data() {
  const waiting = useWaitingHome(undefined);
  const tasks = useQuery(taskListQueryOptions());
  const calendar = useHomeToday();
  const channels = useInfiniteQuery(channelListQueryOptions());
  const items = calendar.data?.items ?? [];
  const ready = readyTasks(tasks.data);
  const failed = failedRoutines(items);
  const busy = (channels.data ?? []).some((channel) => channel.busy);
  return {
    waitingCount: waiting.entries.length,
    // A failed read is the panel's own line; the page keeps its calm layout around it.
    hasWaiting: waiting.entries.length > 0,
    ready,
    failed,
    today: todaysPlan(items),
    channels: channels.data,
    busy,
  };
}
