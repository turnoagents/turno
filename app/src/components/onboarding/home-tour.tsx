import type { TFunction } from "i18next";
import { motion, useReducedMotion } from "motion/react";
import type * as React from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/marks/brand-mark";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

type Placement = "top" | "bottom" | "left" | "right";

type TourStep = {
  id: string;
  /**
   * The `data-tour` names this stop can point at, in order of preference: the first one the screen
   * draws wins. A phone can point at a different control.
   */
  target: readonly string[];
  phoneTarget?: readonly string[];
  title: string;
  text: string;
  example: string | null;
  /** These places live in the phone's menu, and only the phone says so. */
  inPhoneMenu?: boolean;
  /** The connections step draws official marks instead of a sentence. */
  logos?: boolean;
  place: Placement;
  phonePlace: Placement;
};

const CONNECTION_MARKS = [
  { id: "gmail", name: "Gmail" },
  { id: "google-calendar", name: "Google Calendar" },
  { id: "google-drive", name: "Google Drive" },
  { id: "whatsapp", name: "WhatsApp" },
  { id: "slack", name: "Slack" },
  { id: "notion", name: "Notion" },
  { id: "microsoft-outlook", name: "Microsoft Outlook" },
  { id: "hubspot", name: "HubSpot" },
] as const;

function stepsFor(t: TFunction, names: readonly string[]): TourStep[] {
  const first = names[0] ?? "Iris";
  const second = names[1] ?? "Vega";
  const third = names[2] ?? "Ledger";
  return [
    {
      id: "compose",
      target: ["compose"],
      // The phone opens on Conversations, with no box: a request starts at the "+" of its bar.
      phoneTarget: ["compose", "new"],
      title: t("Ask Turno"),
      text: t(
        "Write what you need, the way you would tell a person. Turno understands and hands it to the right agent, or handles it itself if it is about the app.",
      ),
      example: t("“Reply to the customer emails that came in today.”"),
      place: "bottom",
      phonePlace: "bottom",
    },
    {
      id: "agents",
      target: ["agents"],
      title: t("Your team"),
      text: t(
        "Each agent looks after one area, like a coworker. Click one to talk to it directly.",
      ),
      example: t("“{{name}}, create the launch post for Instagram.”", {
        name: first,
      }),
      place: "right",
      phonePlace: "top",
    },
    {
      id: "approvals",
      // The "Waiting for you" panel only exists while something waits; the bell is always there.
      target: ["approvals", "bell"],
      title: t("You approve"),
      text: t(
        "Before sending an email, making a payment or deleting something, the agent asks for your approval here. You decide what it may do on its own.",
      ),
      example: t("“{{name}} wants to send 3 proposals. Approve?”", {
        name: second,
      }),
      place: "right",
      phonePlace: "bottom",
    },
    {
      id: "tasks",
      target: ["tasks"],
      title: t("Tasks"),
      text: t(
        "Everything the agents are working on lives here, with a due date and an owner, like a task board.",
      ),
      example: t("“Monthly report · Ledger · due Friday”"),
      place: "right",
      phonePlace: "top",
    },
    {
      id: "routines",
      target: ["routines"],
      title: t("Routines"),
      text: t(
        "Work that repeats. Set it up once and the agent does it on its own, on the right day and time.",
      ),
      example: t("“Every Monday at 9am, send the weekly sales summary.”"),
      place: "right",
      phonePlace: "top",
    },
    {
      id: "connections",
      target: ["connections"],
      phoneTarget: ["menu"],
      inPhoneMenu: true,
      title: t("Connections"),
      text: t(
        "Connect the apps you already use so the agents can work in them: email, calendar, WhatsApp, spreadsheets and more.",
      ),
      example: null,
      logos: true,
      place: "right",
      phonePlace: "bottom",
    },
    {
      id: "business",
      target: ["business"],
      phoneTarget: ["menu"],
      inPhoneMenu: true,
      title: t("Business"),
      text: t(
        "For using Turno with your team: everyone signs in with their own account, agents are shared, and you decide who can do what.",
      ),
      example: t("“Invite finance and give them the {{name}} agent.”", {
        name: third,
      }),
      place: "right",
      phonePlace: "bottom",
    },
  ];
}

/** The first target of this stop that the screen draws. */
function targetOf(step: TourStep, phone: boolean): HTMLElement | null {
  for (const name of (phone && step.phoneTarget) || step.target) {
    const found = document.querySelector<HTMLElement>(`[data-tour="${name}"]`);
    if (found) return found;
  }
  return null;
}

/**
 * The seven stops of the first-run tour (#504), drawn over the Home.
 *
 * NOT A TOUR LIBRARY. The overlay is one fixed scrim with a cut-out for the target, the highlight,
 * a cursor that walks and clicks once, and the 352px balloon the design draws. It traps focus,
 * takes ←/→/Esc, and does not let a click reach the page under it. A reduced-motion screen gets no
 * cursor and no movement: only the highlight and the balloon.
 *
 * On a phone the last two stops point at the menu button, because Connections and Business live in
 * the drawer this app has (the design's "More" tab is a newer navigation the app does not have yet).
 */
export function HomeTour({
  open,
  onClose,
  agents,
}: {
  open: boolean;
  onClose: () => void;
  /** Real agent names, so the examples use somebody the person actually has. */
  agents: readonly string[];
}) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  /*
   * THE VIEWPORT IS THE FACT, NOT THE HOOK'S FIRST RENDER. `useIsMobile` starts false and only
   * learns the width in an effect; the tour's target list is read in another effect, and on a
   * phone the first read dropped the stops that point at the menu. The width is available now.
   */
  const phone =
    mobile || (typeof window !== "undefined" && window.innerWidth < 768);
  const reduce = useReducedMotion() === true;
  const steps = useMemo(() => stepsFor(t, agents), [t, agents]);
  const [index, setIndex] = useState(0);
  /*
   * ONLY THE STOPS THIS SCREEN DRAWS. A deployment without Business surfaces, or a Home whose
   * agents have not loaded yet, would otherwise leave a step pointing at nothing; the tour would
   * vanish after the previous stop instead of offering its last action. The count follows what is
   * actually there. The design's seven stops are seven whenever Business is configured.
   *
   * READ AFTER THE COMMIT, not during render: the targets are siblings in the Home, so the first
   * render of this component cannot see them yet.
   */
  const [activeSteps, setActiveSteps] = useState<TourStep[]>([]);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [height, setHeight] = useState(0);
  const [visible, setVisible] = useState(false);
  const [phase, setPhase] = useState<"idle" | "cursor" | "click" | "balloon">(
    "idle",
  );
  const balloonRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);

  const step = activeSteps[index];
  const total = activeSteps.length;

  useEffect(() => {
    if (!open) {
      setActiveSteps([]);
      return;
    }
    const read = () => {
      const next = steps.filter((item) => targetOf(item, phone) !== null);
      setActiveSteps((current) =>
        current.length === next.length &&
        current.every((item, at) => item.id === next[at]?.id)
          ? current
          : next,
      );
      setIndex((current) => Math.min(current, Math.max(0, next.length - 1)));
    };
    read();
    // The Home's queries can still be landing when a replay starts from Settings.
    const later = [250, 800].map((delay) => window.setTimeout(read, delay));
    return () => {
      for (const timer of later) window.clearTimeout(timer);
    };
  }, [open, phone, steps]);

  const next = useCallback(() => {
    if (index >= total - 1) {
      onClose();
      return;
    }
    setIndex((current) => Math.min(current + 1, total - 1));
  }, [index, onClose, total]);

  const previousStep = useCallback(() => {
    setIndex((current) => Math.max(current - 1, 0));
  }, []);

  // A new stop starts hidden: measure the target after it is scrolled into view.
  useEffect(() => {
    if (!open || !step) return;
    setVisible(false);
    setPhase("idle");
    setHeight(0);
    const target = targetOf(step, phone);
    if (!target) {
      /*
       * A stop whose target this screen does not draw is skipped, not drawn over the wrong thing.
       * The last one closes the tour instead of leaving an empty overlay.
       */
      if (index < total - 1) {
        setIndex((current) => current + 1);
      } else {
        onClose();
      }
      return;
    }
    target.scrollIntoView({
      behavior: reduce ? "auto" : "smooth",
      block: "center",
      inline: "center",
    });
    const timer = window.setTimeout(
      () => {
        const measured = target.getBoundingClientRect();
        setRect(measured);
        setPhase("cursor");
      },
      reduce ? 0 : 380,
    );
    return () => window.clearTimeout(timer);
  }, [index, onClose, open, phone, reduce, step, total]);

  // Cursor walk (600ms), click wave (240ms), balloon (200ms).
  useEffect(() => {
    if (!open || phase !== "cursor" || !rect) return;
    if (reduce) {
      setPhase("balloon");
      setVisible(true);
      return;
    }
    const click = window.setTimeout(() => setPhase("click"), 600);
    return () => window.clearTimeout(click);
  }, [open, phase, rect, reduce]);

  useEffect(() => {
    if (!open || phase !== "click") return;
    if (reduce) {
      setPhase("balloon");
      setVisible(true);
      return;
    }
    const balloon = window.setTimeout(() => setPhase("balloon"), 240);
    return () => window.clearTimeout(balloon);
  }, [open, phase, reduce]);

  useEffect(() => {
    if (!open || phase !== "balloon") return;
    const shown = window.setTimeout(
      () => {
        setVisible(true);
        primaryRef.current?.focus({ preventScroll: true });
      },
      reduce ? 0 : 200,
    );
    return () => window.clearTimeout(shown);
  }, [open, phase, reduce]);

  // Measure the balloon so it can be placed on the right side before it fades in.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the balloon's content (and so its height) changes with the step and the phone layout, even though the ref is stable.
  useLayoutEffect(() => {
    if (!open || !visible) return;
    const node = balloonRef.current;
    if (!node) return;
    const measure = () => setHeight(node.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, phone, visible, index]);

  // Focus trap, arrows and Escape.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        next();
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        previousStep();
        return;
      }
      if (event.key !== "Tab" || !balloonRef.current) return;
      const focusable = [
        ...balloonRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ];
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!(active instanceof Node) || !balloonRef.current.contains(active)) {
        event.preventDefault();
        first?.focus();
        return;
      }
      if (!event.shiftKey && active === last) {
        event.preventDefault();
        first?.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, onClose, open, previousStep]);

  // While the tour is up, the page under it does not scroll or click.
  useEffect(() => {
    if (!open) return;
    const prevent = (event: Event) => event.preventDefault();
    window.addEventListener("wheel", prevent, { passive: false });
    window.addEventListener("touchmove", prevent, { passive: false });
    return () => {
      window.removeEventListener("wheel", prevent);
      window.removeEventListener("touchmove", prevent);
    };
  }, [open]);

  if (!open || !step) return null;

  const width = phone ? Math.min(358, window.innerWidth - 32) : 352;
  const preferred = phone ? step.phonePlace : step.place;
  const placement = choosePlacement(preferred, rect, width, height || 240);
  const position = placeBalloon(rect, width, height || 240, placement);
  const arrow = arrowPosition(rect, position, width, height || 240, placement);
  const cursor = rect
    ? { x: rect.left + rect.width / 2 - 2, y: rect.top + rect.height / 2 - 2 }
    : null;

  return createPortal(
    <div className="fixed inset-0 z-[80]" data-testid="home-tour">
      <div
        aria-hidden
        className="absolute inset-0 z-[80]"
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      />
      {rect ? (
        <>
          <div
            aria-hidden
            className="pointer-events-none absolute z-[81] rounded-[12px] border-2 border-brand-violet"
            style={{
              left: rect.left - 6,
              top: rect.top - 6,
              width: rect.width + 12,
              height: rect.height + 12,
              boxShadow:
                "0 0 0 6px rgb(127 101 232 / 0.22), 0 0 0 9999px var(--overlay-scrim)",
            }}
          />
          {cursor && !reduce ? (
            <>
              <motion.div
                animate={{ x: cursor.x, y: cursor.y }}
                className="pointer-events-none absolute top-0 left-0 z-[83] size-6"
                initial={false}
                transition={{ duration: 0.6, ease: "easeOut" }}
              >
                <svg
                  aria-hidden
                  className="size-6 drop-shadow-[0_2px_4px_rgb(0_0_0/0.25)]"
                  viewBox="0 0 24 24"
                >
                  <path
                    d="M5 2.5 V19 L9.2 15.1 L12.1 21.2 L14.8 20 L11.9 13.9 L17.6 13.9 Z"
                    fill="#1b1b1b"
                    stroke="#ffffff"
                    strokeWidth="1.6"
                  />
                </svg>
              </motion.div>
              {phase === "click" ? (
                <motion.span
                  animate={{ opacity: 0, scale: 1 }}
                  aria-hidden
                  className="pointer-events-none absolute z-[82] size-7 rounded-full border-2 border-brand-violet"
                  initial={{ opacity: 0.6, scale: 0.4 }}
                  key={`wave-${index}`}
                  style={{ left: cursor.x - 2, top: cursor.y - 2 }}
                  transition={{ duration: 0.24, ease: "easeOut" }}
                />
              ) : null}
            </>
          ) : null}
        </>
      ) : null}

      {rect ? (
        <motion.div
          animate={{ opacity: visible ? 1 : 0, y: visible ? 0 : 8 }}
          aria-label={step.title}
          aria-modal="true"
          className="absolute z-[84] flex flex-col gap-3 rounded-xl border border-border bg-card p-5 shadow-[0_12px_32px_rgb(0_0_0/0.14),0_1px_3px_rgb(0_0_0/0.06)]"
          data-visible={visible ? "yes" : undefined}
          initial={reduce ? false : { opacity: 0, y: 8 }}
          ref={balloonRef}
          role="dialog"
          style={{
            left: position.left,
            top: position.top,
            width,
          }}
          transition={{ duration: reduce ? 0 : 0.2, ease: "easeOut" }}
        >
          <span
            aria-hidden
            className="absolute size-4"
            style={{
              ...arrow.style,
              transform: `rotate(${arrow.rotate}deg)`,
            }}
          >
            <svg
              aria-hidden="true"
              className="size-4 overflow-visible"
              viewBox="0 0 16 16"
            >
              {/* 16 × 9 (Figma "Seta"): the base covers the balloon's line, only the sides are drawn. */}
              <path d="M8 0 L16 9 L0 9 Z" fill="var(--card)" />
              <path
                d="M0 8 L8 0 L16 8"
                fill="none"
                stroke="var(--border)"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-(--text-brand) text-[12px]">
              {t("Step {{step}} of {{total}}", {
                step: index + 1,
                total,
              })}
            </span>
            <button
              className="rounded-sm text-[12px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={onClose}
              type="button"
            >
              {t("Skip tour")}
            </button>
          </div>
          <div className="flex flex-col gap-3">
            <h2 className="font-semibold text-[15px] leading-[18px] text-(--text-strong)">
              {step.title}
            </h2>
            <p className="text-[14px] leading-5 text-(--text-default)">
              {step.text}
              {phone && step.inPhoneMenu
                ? ` ${t("On a phone, it is in the menu.")}`
                : null}
            </p>
          </div>
          {step.logos ? (
            <div className="flex flex-col gap-1.5 rounded-lg bg-muted px-3 py-2.5">
              <span className="font-medium text-[11px] text-muted-foreground">
                {t("Works with")}
              </span>
              <div className="flex flex-wrap items-center gap-2.5 pt-1.5">
                {CONNECTION_MARKS.map((mark) => (
                  <BrandMark
                    className="size-5"
                    id={mark.id}
                    key={mark.id}
                    name={mark.name}
                  />
                ))}
                <span className="font-medium text-[12px] text-muted-foreground">
                  {t("+ more")}
                </span>
              </div>
            </div>
          ) : step.example ? (
            <div className="flex flex-col gap-0.5 rounded-lg bg-muted px-3 py-2.5">
              <span className="font-medium text-[11px] text-muted-foreground">
                {t("Try it")}
              </span>
              <span className="text-[13px] leading-[18px] text-(--text-strong)">
                {step.example}
              </span>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <div aria-hidden className="flex items-center gap-1.5">
              {activeSteps.map((item, at) => (
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    at === index ? "bg-brand-violet" : "bg-(--border-strong)",
                  )}
                  key={item.id}
                />
              ))}
            </div>
            <div className="flex items-center gap-2">
              {index > 0 ? (
                <Button
                  className="h-8 px-3 text-[13px]"
                  onClick={previousStep}
                  size="sm"
                  variant="secondary"
                >
                  {t("Back")}
                </Button>
              ) : null}
              <Button
                className="h-8 px-3 text-[13px]"
                data-testid={index === total - 1 ? "tour-finish" : "tour-next"}
                onClick={next}
                ref={primaryRef}
                size="sm"
              >
                {index === total - 1 ? t("Start using it") : t("Next")}
              </Button>
            </div>
          </div>
        </motion.div>
      ) : null}
    </div>,
    document.body,
  );
}

/** The requested side when it fits, otherwise the opposite one; a phone never points sideways. */
function choosePlacement(
  preferred: Placement,
  rect: DOMRect | null,
  width: number,
  height: number,
): Placement {
  if (!rect) return preferred;
  const gap = 18;
  const margin = 16;
  const fits = (side: Placement) => {
    if (side === "bottom")
      return rect.bottom + gap + height <= window.innerHeight - margin;
    if (side === "top") return rect.top - gap - height >= margin;
    if (side === "right")
      return rect.right + gap + width <= window.innerWidth - margin;
    return rect.left - gap - width >= margin;
  };
  if (fits(preferred)) return preferred;
  const opposite: Record<Placement, Placement> = {
    bottom: "top",
    top: "bottom",
    left: "right",
    right: "left",
  };
  if (fits(opposite[preferred])) return opposite[preferred];
  const order: Placement[] = ["bottom", "top", "right", "left"];
  return order.find(fits) ?? preferred;
}

function placeBalloon(
  rect: DOMRect | null,
  width: number,
  height: number,
  placement: Placement,
): { left: number; top: number } {
  if (!rect) return { left: 16, top: 16 };
  const gap = 18;
  const margin = 16;
  let left = rect.left + rect.width / 2 - width / 2;
  let top = rect.top + rect.height / 2 - height / 2;
  if (placement === "bottom") top = rect.bottom + gap;
  if (placement === "top") top = rect.top - gap - height;
  if (placement === "right") left = rect.right + gap;
  if (placement === "left") left = rect.left - gap - width;
  return {
    left: Math.max(margin, Math.min(left, window.innerWidth - width - margin)),
    top: Math.max(margin, Math.min(top, window.innerHeight - height - margin)),
  };
}

function arrowPosition(
  rect: DOMRect | null,
  position: { left: number; top: number },
  width: number,
  height: number,
  placement: Placement,
): { rotate: number; style: React.CSSProperties } {
  if (!rect) return { rotate: 0, style: {} };
  if (placement === "bottom") {
    return {
      rotate: 0,
      style: {
        left: Math.max(
          14,
          Math.min(rect.left + rect.width / 2 - position.left - 8, width - 30),
        ),
        top: -8,
      },
    };
  }
  if (placement === "top") {
    return {
      rotate: 180,
      style: {
        left: Math.max(
          14,
          Math.min(rect.left + rect.width / 2 - position.left - 8, width - 30),
        ),
        // The offset starts inside the balloon's 1px line, on both edges.
        top: height - 10,
      },
    };
  }
  if (placement === "right") {
    return {
      rotate: -90,
      style: {
        left: -8,
        top: Math.max(
          14,
          Math.min(rect.top + rect.height / 2 - position.top - 8, height - 30),
        ),
      },
    };
  }
  return {
    rotate: 90,
    style: {
      left: width - 10,
      top: Math.max(
        14,
        Math.min(rect.top + rect.height / 2 - position.top - 8, height - 30),
      ),
    },
  };
}
