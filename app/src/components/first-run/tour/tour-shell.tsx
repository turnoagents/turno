import { IconChevronLeft } from "@tabler/icons-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/**
 * THE TOUR'S OWN PALETTE (#809, Figma 🚀 Primeiros passos). The approved screens are drawn in a
 * neutral graphite (dark) and paper (light) that the app's tokens do not carry, so they are named
 * here once, as variables, and every tour piece reads them. Light first; `.dark` swaps them.
 */
export const TOUR_PALETTE = cn(
  "[--tour-bg:#ffffff] [--tour-panel:#f7f7f7] [--tour-line:#e7e7e7] [--tour-card:#ffffff]",
  "[--tour-card-line:#dcdcdc] [--tour-ink:#1b1b1b] [--tour-muted:#5f5f5f] [--tour-faint:#6f6f6f]",
  "[--tour-button:#1b1b1b] [--tour-button-ink:#ffffff] [--tour-dash:#dcdcdc] [--tour-chip:rgba(0,0,0,0.05)]",
  "dark:[--tour-bg:#151515] dark:[--tour-panel:#1c1c1c] dark:[--tour-line:#2b2b2b] dark:[--tour-card:#212121]",
  "dark:[--tour-card-line:#363636] dark:[--tour-ink:#ededeb] dark:[--tour-muted:#a6a6a3] dark:[--tour-faint:#71716e]",
  "dark:[--tour-button:#ededeb] dark:[--tour-button-ink:#0b0b0c] dark:[--tour-dash:#363636] dark:[--tour-chip:rgba(255,255,255,0.05)]",
);

/** Smooth deceleration curve exported from Figma Motion (no bounce, CEO 12/12). */
export const TOUR_EASE = [0.22, 1, 0.36, 1] as const;

/** The screen leaves before the next one comes in: short vertical glide, no bounce (Figma Motion). */
export function useTourMotion() {
  const reduced = useReducedMotion() === true;
  return {
    initial: reduced ? { opacity: 0 } : { opacity: 0, y: 10 },
    animate: { opacity: 1, y: 0 },
    exit: reduced ? { opacity: 0 } : { opacity: 0, y: -8 },
    transition: {
      duration: reduced ? 0.12 : 0.36,
      ease: TOUR_EASE,
    },
  } as const;
}

/** Staggered entrance for individual elements inside a tour screen (exported from Figma Motion). */
export function tourStagger(index: number, reduced: boolean, offsetY = 12) {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      transition: { duration: 0.12 },
    } as const;
  }
  return {
    initial: { opacity: 0, y: offsetY },
    animate: { opacity: 1, y: 0 },
    transition: {
      duration: 0.42,
      delay: 0.06 + index * 0.07,
      ease: TOUR_EASE,
    },
  } as const;
}

/**
 * One tour screen: the scene in its panel on the left, the words on the right; on a phone the words
 * come first, the scene under them, and the main action sits at the bottom where the thumb is.
 */
export function TourShell({
  stepKey,
  index,
  total,
  onBack,
  title,
  lede,
  scene,
  actions,
  fine,
  body,
  bodyKey,
  bare = false,
}: {
  /** Changes when the screen changes, so the old one fades out before the new one comes in. */
  stepKey: string;
  /** Where the person is on the dashes, from 0. Sign-in is the first dash, already behind them. */
  index: number;
  total: number;
  onBack?: () => void;
  title: ReactNode;
  lede: ReactNode;
  scene: ReactNode;
  actions: ReactNode;
  fine?: ReactNode;
  /**
   * Replaces the words and the action while a flow of its own runs there (the AI sign-in, which is
   * the same `AddFlow` as Settings). The scene stays.
   */
  body?: ReactNode;
  /** Which screen of that flow is open, so each one comes in with the tour's own movement. */
  bodyKey?: string;
  /** "All set" has no way back and no dashes: the tour is over. */
  bare?: boolean;
}) {
  const { t } = useTranslation();
  const reduced = useReducedMotion() === true;
  const move = useTourMotion();
  const wide = useWide();
  return (
    <div
      className={cn(
        TOUR_PALETTE,
        "min-h-svh w-full bg-(--tour-bg) text-(--tour-ink) antialiased lg:grid lg:h-svh lg:grid-cols-[minmax(0,700fr)_minmax(0,728fr)] lg:gap-0 lg:p-3",
      )}
      data-testid="tour"
      data-step={stepKey}
    >
      {/* The scene panel. On a phone it is not a panel: the scene sits in the column. */}
      <div className="hidden min-h-0 items-center justify-center overflow-hidden rounded-xl border border-(--tour-line) bg-(--tour-panel) lg:flex">
        <AnimatePresence initial={false} mode="wait">
          <motion.div
            className="flex w-full items-center justify-center px-8"
            key={stepKey}
            {...move}
          >
            {wide ? scene : null}
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="relative flex min-h-svh flex-col px-6 pt-[max(20px,env(safe-area-inset-top))] pb-[max(20px,env(safe-area-inset-bottom))] lg:min-h-0 lg:px-0 lg:pt-[43px] lg:pb-[44px] lg:pl-[83px] lg:pr-[112px]">
        <header className="flex h-10 items-center justify-between">
          {onBack && !bare ? (
            <button
              aria-label={t("Back")}
              className="grid size-10 place-items-center rounded-full border border-(--tour-card-line) text-(--tour-ink) transition-colors hover:bg-(--tour-chip) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tour-ink)"
              onClick={onBack}
              type="button"
            >
              <IconChevronLeft aria-hidden="true" size={16} stroke={1.75} />
            </button>
          ) : (
            <span />
          )}
          {bare ? null : <Dashes index={index} total={total} />}
        </header>

        <AnimatePresence initial={false} mode="wait">
          <motion.main
            className="flex flex-1 flex-col pt-7 lg:justify-center lg:pt-0 lg:pb-[56px]"
            key={stepKey}
            {...move}
          >
            {body ? (
              <motion.div
                className="w-full lg:max-w-[480px]"
                key={bodyKey}
                {...tourStagger(0, reduced, 12)}
              >
                {body}
              </motion.div>
            ) : (
              <div className="flex w-full flex-1 flex-col lg:max-w-[460px] lg:flex-none">
                <motion.h1
                  className="text-[30px] leading-[36px] font-semibold tracking-[-0.032em] text-balance lg:max-w-[430px] lg:text-[42px] lg:leading-[48px]"
                  {...tourStagger(0, reduced, 12)}
                >
                  {title}
                </motion.h1>
                <motion.p
                  className="mt-3 text-[15px] leading-[23px] text-pretty text-(--tour-muted) lg:mt-[14px] lg:max-w-[440px] lg:text-base lg:leading-[25px]"
                  {...tourStagger(1, reduced, 12)}
                >
                  {lede}
                </motion.p>
                {/* On a phone the scene lives here, between the words and the action. */}
                {wide ? null : (
                  <div className="mt-6 flex justify-center">{scene}</div>
                )}
                <motion.div
                  className="mt-auto pt-6 lg:mt-[30px] lg:pt-0"
                  {...tourStagger(2, reduced, 12)}
                >
                  {actions}
                </motion.div>
              </div>
            )}
          </motion.main>
        </AnimatePresence>

        {fine ? (
          <p className="mt-4 text-center text-xs leading-[18px] text-pretty text-(--tour-faint) lg:mt-0 lg:max-w-[540px] lg:text-left">
            {fine}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The scene is drawn once, in the panel on a wide window or in the column on a narrow one, so a
 * scene that holds a choice (the freedom switch, the AI list) never exists twice on the page.
 * Without `matchMedia` (tests) the wide layout is the answer.
 */
const WIDE = "(min-width: 1024px)";
function useWide(): boolean {
  const [wide, setWide] = useState(() =>
    typeof window === "undefined" || typeof window.matchMedia !== "function"
      ? true
      : window.matchMedia(WIDE).matches,
  );
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    )
      return;
    const query = window.matchMedia(WIDE);
    const change = () => setWide(query.matches);
    query.addEventListener("change", change);
    change();
    return () => query.removeEventListener("change", change);
  }, []);
  return wide;
}

function Dashes({ index, total }: { index: number; total: number }) {
  const { t } = useTranslation();
  return (
    <div
      aria-label={t("Step {{current}} of {{total}}", {
        current: index + 1,
        total,
      })}
      className="flex gap-[5px]"
      role="img"
    >
      {Array.from({ length: total }, (_, at) => (
        <span
          className={cn(
            "h-[3px] w-[22px] rounded-sm transition-colors duration-300",
            at === index ? "bg-(--tour-ink)" : "bg-(--tour-dash)",
          )}
          // biome-ignore lint/suspicious/noArrayIndexKey: the dashes are positions, never reordered.
          key={at}
        />
      ))}
    </div>
  );
}

/** The main action: a light pill on dark, a dark one on light, 46 px tall. */
export function TourPrimary({
  children,
  onClick,
  disabled,
  busy,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  return (
    <button
      aria-busy={busy || undefined}
      className="inline-flex h-[46px] w-full items-center justify-center gap-2 rounded-full bg-(--tour-button) px-6 text-[15px] font-semibold text-(--tour-button-ink) transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tour-ink) disabled:opacity-60 lg:w-[320px]"
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}

/** "Not now", "Open again", "Cancel": quiet text under the main action. */
export function TourLink({
  children,
  onClick,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      className="block w-full py-2 text-center text-[14.5px] font-medium text-(--tour-muted) transition-colors hover:text-(--tour-ink) disabled:opacity-40 lg:mt-[12px] lg:w-auto lg:py-1 lg:text-left"
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}

/** Under the actions: nothing here is a one-time chance. */
export function TourLater({ children }: { children: ReactNode }) {
  return (
    <p className="mt-2 text-center text-[13px] leading-[19px] text-pretty text-(--tour-faint) lg:mt-[10px] lg:text-left">
      {children}
    </p>
  );
}

export function TourActions({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-1 lg:gap-0">{children}</div>;
}

/** A mascot's head, cut from the approved art (`public/onboarding`). */
export function AgentHead({
  who,
  size,
  className,
}: {
  who: "joana" | "gilbert" | "frank" | "wilson" | "amelie" | "turno";
  size: number;
  className?: string;
}) {
  return (
    <img
      alt=""
      className={cn("shrink-0 rounded-full object-cover", className)}
      draggable={false}
      height={size}
      src={`/onboarding/${who}.webp`}
      width={size}
    />
  );
}
