import { useReducedMotion } from "motion/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { ColorId } from "@/components/agents/bot-face-art";
import { BrandLogotype } from "@/components/brand/brand-mark";
import { appConfig } from "@/lib/generated/application-config";
import { cn } from "@/lib/utils";
import { type FaceAnim, FirstRunFace } from "./face";
import type { ActiveReaction, LookAt, Reaction } from "./mascot";

const PRODUCT = appConfig.brand.productName;

/** How many steps the progress line has, and which one the person is on (0 to 3). */
const MARKS = 4;
const MARK_IDS = ["welcome", "area", "goals", "turno"] as const;

export type SceneFace = {
  mode: "ring" | "agent";
  color?: ColorId;
  gaze?: 0 | 1 | 2;
  anim?: FaceAnim;
  label?: string;
  /** A first-run area, which gives the agent its detail. */
  area?: string | null;
  /** The exact seed of an agent already made. */
  seed?: string;
  /** Big on the screens that are a moment, small on the ones that are a detail. */
  size: "big" | "small";
};

type StageApi = {
  setFace: (face: SceneFace) => void;
  setScreen: (id: string) => void;
  actor: HTMLElement | null;
  /** Fades the copy out, runs `change`, and lets the next screen come in. */
  swap: (change: () => void) => void;
  /**
   * Makes the Turno react to what the person just did (see `mascot.ts`). `null` lets go of a
   * reaction that holds, such as "thinking", and the face rests again.
   */
  react: (kind: Reaction | null) => void;
  /** Where the Turno looks while a field has the person's attention; null follows the cursor. */
  look: (at: LookAt) => void;
};

const StageContext = createContext<StageApi | null>(null);

/** The stage when there is one: the Turno's lines also draw in places that have no stage. */
export function useOptionalStage(): StageApi | null {
  return useContext(StageContext);
}

export function useStage(): StageApi {
  const stage = useContext(StageContext);
  if (!stage) throw new Error("A first-run screen must be inside the stage.");
  return stage;
}

/**
 * The stage every first-run screen shares: the logotype and "Finish later" on top, the face on one
 * side, the copy on the other, and the way along at the bottom. The face is one element that stays
 * through every screen (see `FirstRunFace`); screens say how it should look with `Scene`.
 *
 * On a phone the face sits at the top left, small, the copy fills the rest, and the main action is
 * pinned to the bottom of the screen where the thumb is (see `Actions`).
 */
export function FirstRunStage({
  progress,
  label,
  onSkip,
  skipLabel,
  children,
}: {
  progress: number;
  label: string;
  onSkip: () => void;
  skipLabel: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const reduced = useReducedMotion() === true;
  const [face, setFace] = useState<SceneFace>({ mode: "ring", size: "big" });
  const [actor, setActor] = useState<HTMLElement | null>(null);
  const copy = useRef<HTMLElement>(null);
  const [screen, setScreen] = useState<string>();
  const [reaction, setReaction] = useState<ActiveReaction | null>(null);
  const [lookAt, setLookAt] = useState<LookAt>(null);
  const reactions = useRef(0);
  const react = useCallback((kind: Reaction | null) => {
    reactions.current += 1;
    setReaction(kind ? { kind, id: reactions.current } : null);
  }, []);

  // The new screen comes up from below in 260 ms. Web Animations rather than a re-key, so what the
  // person typed on a screen is not thrown away when the words around it change.
  useEffect(() => {
    if (reduced || !screen) return;
    const element = copy.current;
    if (!element || typeof element.animate !== "function") return;
    const run = element.animate(
      [
        { opacity: 0, transform: "translateY(14px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 260, easing: "cubic-bezier(0.2, 0.8, 0.3, 1)", fill: "both" },
    );
    return () => run.cancel();
  }, [screen, reduced]);

  const swap = useCallback(
    (change: () => void) => {
      const element = copy.current;
      if (reduced || !element || typeof element.animate !== "function") {
        change();
        return;
      }
      // The old screen leaves in 120 ms: it fades and lifts 6 px.
      const run = element.animate(
        [
          { opacity: 1, transform: "none" },
          { opacity: 0, transform: "translateY(-6px)" },
        ],
        { duration: 120, easing: "ease-in", fill: "forwards" },
      );
      run.onfinish = () => {
        change();
        run.cancel();
      };
    },
    [reduced],
  );

  const api: StageApi = {
    setFace,
    setScreen,
    actor,
    swap,
    react,
    look: setLookAt,
  };
  const lastMark = MARKS - 1;
  const percent = (Math.min(progress, lastMark) / lastMark) * 100;
  return (
    <StageContext.Provider value={api}>
      <div
        className="relative grid min-h-svh grid-rows-[auto_auto_1fr] bg-background text-foreground lg:h-svh lg:grid-rows-[auto_1fr_auto] lg:overflow-hidden"
        data-testid="first-run"
      >
        <header className="flex items-center justify-between px-5 pt-3.5 pb-2 lg:px-14 lg:py-[26px]">
          <BrandLogotype height={22} label={PRODUCT} />
          <button
            className="rounded-sm border-b border-transparent px-0.5 py-2 text-[15px] text-muted-foreground transition-colors hover:border-border hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            onClick={onSkip}
            type="button"
          >
            {skipLabel}
          </button>
        </header>

        <div
          aria-label={t("Step {{n}} of {{total}}: {{label}}", {
            n: Math.min(progress, lastMark) + 1,
            total: MARKS,
            label,
          })}
          className="order-last hidden items-center gap-[18px] px-14 pb-[34px] pl-[120px] text-sm text-muted-foreground lg:flex"
          role="img"
        >
          <div className="relative h-0.5 w-60 rounded-full bg-border">
            <div
              className="fr-progress-bar absolute top-0 left-0 h-0.5 rounded-full bg-(--brand-accent)"
              style={{ width: `${percent}%` }}
            />
            {MARK_IDS.map((id, i) => (
              <span
                className="absolute -top-0.5 size-1.5 -translate-x-1/2 rounded-full bg-border"
                key={id}
                style={{ left: `${(i / lastMark) * 100}%` }}
              />
            ))}
            <span
              className="fr-progress-dot absolute -top-1 size-2.5 -translate-x-1/2 rounded-full bg-(--brand-accent) shadow-[0_0_0_4px_var(--background)]"
              style={{ left: `${percent}%` }}
            />
          </div>
          <span>
            {Math.min(progress, lastMark) + 1} {t("of")} {MARKS} · {label}
          </span>
        </div>
        <div
          aria-hidden="true"
          className="order-first grid grid-cols-4 gap-1.5 px-5 pt-[max(10px,env(safe-area-inset-top))] pb-1.5 lg:hidden"
        >
          {MARK_IDS.map((id, i) => (
            <span
              className={cn(
                "fr-seg h-1 rounded-full",
                i <= progress ? "bg-(--brand-accent)" : "bg-border",
              )}
              key={id}
            />
          ))}
        </div>

        <main className="grid min-h-0 grid-cols-1 grid-rows-[auto_1fr] items-stretch px-5 lg:grid-cols-[minmax(0,600px)_minmax(0,1fr)] lg:grid-rows-none lg:items-stretch lg:gap-10 lg:pr-14 lg:pl-[120px]">
          <section
            className="flex min-h-0 max-w-none flex-col pb-[max(18px,env(safe-area-inset-bottom))] lg:max-h-full lg:max-w-[560px] lg:overflow-y-auto lg:pb-5 lg:pr-1"
            data-testid="first-run-copy"
            ref={copy}
          >
            {children}
          </section>
          <aside
            className="order-first grid min-w-0 grid-cols-[auto_1fr] content-start items-center gap-3.5 pt-4 pb-3 lg:order-none lg:grid-cols-1 lg:place-items-center lg:content-center lg:gap-7 lg:py-0"
            data-testid="first-run-actor"
          >
            <div
              className={cn(
                "fr-size shrink-0",
                face.size === "big"
                  ? "w-[104px] lg:w-[min(340px,28vw)]"
                  : "w-[64px] lg:w-[min(150px,12vw)]",
              )}
            >
              <FirstRunFace
                anim={face.anim}
                area={face.area}
                color={face.color}
                gaze={face.gaze}
                label={face.label}
                lookAt={lookAt}
                mode={face.mode}
                reaction={reaction}
                seed={face.seed}
              />
            </div>
            <div className="min-w-0 lg:w-full" ref={setActor} />
          </aside>
        </main>
      </div>
    </StageContext.Provider>
  );
}

/**
 * One screen: how the face looks while it is up, and its copy as children. `side` goes beside or
 * under the face (the agent's first request, the colour choices).
 */
export function Scene({
  id,
  face,
  side,
  children,
}: {
  id: string;
  face: SceneFace;
  side?: ReactNode;
  children: ReactNode;
}) {
  const { setFace, setScreen, actor } = useStage();
  const { mode, color, gaze, anim, label, area, seed, size } = face;
  useLayoutEffect(() => {
    setFace({ mode, color, gaze, anim, label, area, seed, size });
  }, [setFace, mode, color, gaze, anim, label, area, seed, size]);
  useLayoutEffect(() => {
    setScreen(id);
  }, [setScreen, id]);
  return (
    <>
      {children}
      {side && actor ? createPortal(side, actor) : null}
    </>
  );
}
