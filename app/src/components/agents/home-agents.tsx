import { IconChevronRight } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { type HomeAgent, homeAgentsInOrder } from "@/lib/agents/home-order";
import type { AgentProfile } from "@/lib/agents/queries";
import { useOpenAgentMain } from "@/lib/agents/use-open-agent-main";
import type { ChannelSummary } from "@/lib/channels/queries";
import { cn } from "@/lib/utils";

/** How long a scroll or a finger freezes the order before new activity may move it. */
const HOLD_ORDER_MS = 250;

/**
 * "Your agents" on the home page: every agent the person uses, shared ones included, under the
 * composer. The ready-made agents are not here any more: they live in Agents, under their own tab.
 *
 * Three forms, one list (#492, #498):
 * - `fill`: the phone's list takes the rest of the first screen and scrolls inside it, with the
 *   page's own content (numbers, panels) continuing under it;
 * - `boxed`: the computer's list takes its own height up to three whole rows (214 px), and only
 *   then scrolls inside the page, which does not move;
 * - neither: a short screen or the start card, where the page scrolls and three cards are never
 *   squeezed into nothing.
 *
 * A thin bar on the right says there is more, because the platform's own scrollbar is an overlay
 * that hides until the list moves (the screenshots and the person both need to see it).
 */
export function HomeAgents({
  agents,
  channels,
  fill = false,
  boxed = false,
  loading = false,
  footer,
}: {
  agents: readonly AgentProfile[];
  /** The roster's loaded conversations, the same source the tap's main comes from. */
  channels?: readonly ChannelSummary[] | undefined;
  /** The phone's list takes the rest of the screen and scrolls inside it. */
  fill?: boolean;
  /** The computer's list: as tall as it needs, up to three rows, four columns, scrolling after. */
  boxed?: boolean;
  /**
   * The roster is still on its way. Only the desktop list reserves room for it — three rows, so the
   * page does not jump when the cards arrive (#628 r3); the phone keeps its own layout.
   */
  loading?: boolean;
  /** The home's last row inside the same scroll (the Business link), when there is one. */
  footer?: ReactNode;
}) {
  const { t } = useTranslation();
  const ordered = useMemo(
    () => homeAgentsInOrder(agents, channels),
    [agents, channels],
  );
  const [held, setHeld] = useState<string[] | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const releaseTimer = useRef<number | undefined>(undefined);
  const listRef = useRef<HTMLUListElement | null>(null);
  const [bar, setBar] = useState<{ height: number; top: number } | null>(null);
  const clearRelease = () => {
    if (releaseTimer.current !== undefined) {
      window.clearTimeout(releaseTimer.current);
      releaseTimer.current = undefined;
    }
  };
  // Hold the order while a finger is down or the list is moving: a new message must not move a
  // card out from under the tap or the scroll.
  const hold = () => {
    clearRelease();
    setHeld((current) => current ?? ordered.map((row) => row.agent.id));
  };
  const release = () => {
    clearRelease();
    releaseTimer.current = window.setTimeout(() => {
      releaseTimer.current = undefined;
      setHeld(null);
    }, HOLD_ORDER_MS);
  };
  useEffect(
    () => () => {
      if (releaseTimer.current !== undefined) {
        window.clearTimeout(releaseTimer.current);
      }
    },
    [],
  );
  const shown: HomeAgent[] = held
    ? held
        .map((id) => ordered.find((row) => row.agent.id === id))
        .filter((row): row is HomeAgent => row !== undefined)
    : ordered;

  /**
   * The bar's thumb, from the list's own numbers. Drawn rather than left to the platform: macOS
   * and iOS scrollbars are overlays that stay hidden until a scroll, so a list resting at the top
   * gives no sign that four more rows wait below (#498 review).
   */
  const measure = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const overflow = list.scrollHeight - list.clientHeight;
    if (overflow <= 1) {
      setBar(null);
      return;
    }
    const track = list.clientHeight;
    const height = Math.max(
      16,
      Math.round(track * (list.clientHeight / list.scrollHeight)),
    );
    const top = Math.round((track - height) * (list.scrollTop / overflow));
    setBar((current) =>
      current?.height === height && current.top === top
        ? current
        : { height, top },
    );
  }, []);

  // The bar must be measured again when the number of cards changes, not only when the box does.
  // biome-ignore lint/correctness/useExhaustiveDependencies: shown.length is the change to watch.
  useEffect(() => {
    if (!fill && !boxed) {
      setBar(null);
      return;
    }
    measure();
    const list = listRef.current;
    if (!list) return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [boxed, fill, measure, shown.length]);

  /*
   * THE LOADING LIST KEEPS THE OLD FIXED HEIGHT (#628 r3). With nothing loaded there is no content
   * to follow, and the page would jump by two rows when the cards arrive; this is the one place the
   * 214 px is still reserved. It is not drawn on the phone, whose list is the rest of the screen.
   */
  if (loading) {
    if (!boxed) return null;
    return (
      <section
        aria-labelledby="gallery-own-heading"
        className="@container w-full"
        data-tour="agents"
      >
        <div className="flex h-[22px] items-center justify-between gap-4">
          <h2
            className="font-semibold text-[15px] leading-[22px] tracking-[-0.075px]"
            id="gallery-own-heading"
          >
            {t("Your agents")}
          </h2>
        </div>
        <div
          aria-hidden
          className="mt-3 grid h-[214px] grid-cols-1 content-start gap-2 overflow-hidden @[400px]:grid-cols-2 @[640px]:grid-cols-3 @[960px]:grid-cols-4"
          data-testid="home-agents-skeleton"
        >
          {Array.from({ length: 12 }).map((_, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a skeleton has no identity of its own; the count is fixed.
            <Skeleton className="min-h-[66px] rounded-lg" key={index} />
          ))}
        </div>
      </section>
    );
  }

  if (agents.length === 0) return null;

  return (
    <section
      aria-labelledby="gallery-own-heading"
      className={cn(
        "@container w-full",
        fill && "flex min-h-0 flex-1 flex-col",
      )}
      data-tour="agents"
    >
      <div className="flex h-[22px] items-center justify-between gap-4">
        <h2
          className="font-semibold text-[15px] leading-[22px] tracking-[-0.075px]"
          id="gallery-own-heading"
        >
          {t("Your agents")}
        </h2>
      </div>
      <div
        className={cn(
          fill && "relative flex min-h-0 flex-1 flex-col",
          boxed && "relative",
        )}
      >
        {/*
          THE COMPUTER'S LIST IS AS TALL AS WHAT IT HOLDS (#628 r3): one row with four agents, two
          with eight, and only past three rows (3 x 66 + 2 x 8 = 214) does it scroll. A fixed box
          left two empty rows under a short roster. On the phone the list is the rest of the first
          screen; four columns at 1160 on the computer, one on the phone. The row snap keeps a card
          from resting cut in half.
        */}
        <ul
          className={cn(
            "mt-3 grid grid-cols-1 content-start gap-2",
            fill &&
              "min-h-0 flex-1 snap-y snap-mandatory overflow-y-auto pb-[var(--phone-tab-clear,0px)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
            boxed &&
              "max-h-[214px] snap-y snap-mandatory overflow-y-auto overscroll-contain @[400px]:grid-cols-2 @[640px]:grid-cols-3 @[960px]:grid-cols-4",
          )}
          data-home-list={fill ? "scroll" : undefined}
          data-testid="home-agents-list"
          onPointerCancel={release}
          onPointerDown={hold}
          onPointerLeave={release}
          onPointerUp={release}
          onScroll={(event) => {
            hold();
            release();
            setScrolled(event.currentTarget.scrollTop > 2);
            measure();
            const root = document.documentElement;
            if (event.currentTarget.scrollTop > 2)
              root.setAttribute("data-edge", "scrolled");
            else root.removeAttribute("data-edge");
          }}
          ref={listRef}
        >
          {shown.map(({ agent }) => (
            <HomeAgentCard agent={agent} key={agent.id} />
          ))}
          {fill && footer ? (
            <li className="empty:hidden" data-home-footer>
              {footer}
            </li>
          ) : null}
        </ul>
        {fill ? (
          <>
            <div
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-x-0 top-0 h-8 bg-linear-to-b from-background to-transparent transition-opacity duration-150",
                scrolled ? "opacity-100" : "opacity-0",
              )}
            />
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-linear-to-t from-background to-transparent"
            />
          </>
        ) : null}
        {bar ? (
          <div
            aria-hidden
            className="pointer-events-none absolute top-3 right-1 bottom-0 w-1"
            data-testid="home-agents-bar"
          >
            <div
              className="absolute inset-x-0 rounded-full bg-(--text-faint)"
              data-testid="home-agents-thumb"
              style={{
                height: bar.height,
                transform: `translateY(${bar.top}px)`,
              }}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}

/**
 * One card of "Your agents": a tap opens the conversation the Bot lives in, not its configuration
 * (#482, CEO 24/11). The settings stay one step away in Agents, as they were. The rule is the
 * sidebar's, through `useOpenAgentMain`, so the two can never disagree about where a Bot lives.
 */
function HomeAgentCard({ agent }: { agent: AgentProfile }) {
  const { linkProps, onClick, opening, problem } = useOpenAgentMain(agent);
  return (
    <li className="min-w-0 snap-start">
      <Link
        aria-busy={opening || undefined}
        className="flex min-h-[66px] items-center gap-3 rounded-lg border border-border bg-card px-4 py-[14px] transition-colors hover:border-ring dark:border-transparent"
        onClick={onClick}
        {...linkProps}
      >
        <AbstractAvatar
          imageUrl={agent.avatarImageUrl}
          name={agent.name}
          seed={agent.avatarSeed}
          size={32}
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className="truncate text-[14px] leading-5 font-medium"
            title={agent.name}
          >
            {agent.name}
          </span>
          {agent.title ? (
            <span className="truncate text-[12px] text-muted-foreground leading-4">
              {agent.title}
            </span>
          ) : null}
        </span>
        <IconChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
      </Link>
      {problem ? (
        <p className="mt-1 px-1 text-destructive text-xs" role="alert">
          {problem}
        </p>
      ) : null}
    </li>
  );
}
