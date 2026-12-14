import {
  ABOUT_SEGMENTS,
  type AboutSegment,
  type AboutUsage,
} from "@openbot/shared/about-you";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { saveOnboardingAboutMutationOptions } from "@/lib/onboarding/about";
import { cn } from "@/lib/utils";
import {
  TOUR_EASE,
  TourActions,
  TourLink,
  TourPrimary,
  TourShell,
  tourStagger,
} from "./tour-shell";
import { TurnoWave } from "./turno-wave";

const SEGMENT_LABELS: Record<AboutSegment, string> = {
  personal: "Personal use",
  retail: "Retail & commerce",
  services: "Services & agency",
  health: "Healthcare",
  education: "Education",
  tech: "Technology",
  real_estate: "Real estate",
  other: "Other",
};

/*
 * Measures, colours and words from the Figma frames "Onboarding · 8 sobre você" (601:110172 ramo
 * escolhido, 601:110319 com o meu time, 601:110472 quer o Business). The frames are dark; the light
 * values are the same tour tokens every other step uses. The one colour of its own is the selection
 * blue, #38b6ff, and the Business card's blue-to-violet gradient.
 */
const SOLO_FACE = "/rostos/feltro-001.webp";
const TEAM_FACES = [
  "/rostos/feltro-031.webp",
  "/rostos/feltro-033.webp",
  "/rostos/feltro-009.webp",
];
const BUSINESS_FACE = "/rostos/feltro-053.webp";

/**
 * Final step of the onboarding tour ("About you", #505/#809): completely optional segment,
 * solo/team usage, and business opt-in, with animated Turno at the top and reduced-motion poster
 * fallback. "Enter Turno" is always active; "Skip" enters without saving anything.
 */
export function AboutYouStep({
  index,
  total,
  onBack,
  onDone,
  leaving = false,
  leaveError = false,
}: {
  index: number;
  total: number;
  onBack?: () => void;
  onDone: () => void;
  leaving?: boolean;
  leaveError?: boolean;
}) {
  const { t } = useTranslation();
  const reduced = useReducedMotion() === true;
  const queryClient = useQueryClient();
  const save = useMutation(saveOnboardingAboutMutationOptions(queryClient));

  const [segment, setSegment] = useState<AboutSegment | null>(null);
  const [usage, setUsage] = useState<AboutUsage | null>(null);
  const [wantsBusiness, setWantsBusiness] = useState(false);

  const hasSelection = segment !== null || usage !== null || wantsBusiness;

  const enter = async () => {
    if (hasSelection) {
      try {
        await save.mutateAsync({
          segment,
          usage,
          wantsBusiness,
        });
      } catch {
        // Never block entry if saving fails or central is unreachable.
      }
    }
    onDone();
  };

  const skip = () => {
    // Skip enters the app without saving anything.
    onDone();
  };

  // The frame breaks the title after the colon on a wide screen; the words stay one sentence.
  const [titleHead, titleTail] = t("One last thing: tell me about you.").split(
    /(?<=:)\s+/,
  );

  return (
    <TourShell
      actions={
        <TourActions>
          <TourPrimary
            busy={leaving || save.isPending}
            disabled={leaving || save.isPending}
            onClick={() => void enter()}
          >
            {t("Enter Turno")}
          </TourPrimary>
          <TourLink disabled={leaving || save.isPending} onClick={skip}>
            {t("Skip")}
          </TourLink>
          {leaveError ? (
            <p className="mt-2 text-xs text-destructive" role="alert">
              {t("Couldn't finish. Try again.")}
            </p>
          ) : null}
        </TourActions>
      }
      fine={t("You start for free. Nothing you tick here changes your plan.")}
      index={index}
      lede={t(
        "Three taps, all optional. With this, Turno starts with examples from your field.",
      )}
      onBack={onBack}
      scene={
        <div className="flex w-full max-w-[480px] flex-col text-left">
          <motion.div
            className="flex items-center gap-3.5"
            {...tourStagger(0, reduced, 10)}
          >
            <div className="size-[84px] shrink-0">
              <TurnoWave
                className="size-full scale-125"
                label={t("Turno")}
                reduced={reduced}
              />
            </div>
            <p className="min-w-0 flex-1 rounded-[16px] rounded-tl-[4px] bg-(--tour-card) px-4 py-3 text-[15px] leading-[1.45] text-(--tour-ink) dark:bg-[#1e1e1e]">
              {t(
                "One last thing! Tell me quickly, so I can start with examples your way.",
              )}
            </p>
          </motion.div>

          <motion.div {...tourStagger(1, reduced, 12)}>
            <Question label={t("What will you use it for?")}>
              <div className="flex flex-wrap gap-2">
                {ABOUT_SEGMENTS.map((id) => {
                  const selected = segment === id;
                  return (
                    <button
                      aria-pressed={selected}
                      className={cn(
                        "h-[38px] rounded-full border-[1.5px] px-3.5 text-[13.5px] font-medium leading-[1.45] transition-[color,border-color,background-color] duration-200",
                        selected
                          ? "border-[#38b6ff] bg-[#38b6ff]/10 text-(--tour-ink) dark:bg-[#38b6ff]/12"
                          : "border-(--tour-card-line) text-(--tour-muted) hover:text-(--tour-ink) dark:border-[#2c2c2c] dark:text-[#b2b5c1]",
                      )}
                      key={id}
                      onClick={() => setSegment(selected ? null : id)}
                      type="button"
                    >
                      {t(SEGMENT_LABELS[id])}
                    </button>
                  );
                })}
              </div>
            </Question>
          </motion.div>

          <motion.div {...tourStagger(2, reduced, 12)}>
            <Question label={t("Solo or with your team?")}>
              <div className="grid grid-cols-2 gap-3" role="radiogroup">
                <UsageCard
                  faces={[SOLO_FACE]}
                  hint={t("For my day to day")}
                  label={t("Just me")}
                  onPick={() => setUsage(usage === "solo" ? null : "solo")}
                  selected={usage === "solo"}
                />
                <UsageCard
                  faces={TEAM_FACES}
                  hint={t("I want to see how it works with other people")}
                  label={t("With my team")}
                  onPick={() => setUsage(usage === "team" ? null : "team")}
                  selected={usage === "team"}
                />
              </div>
              <AnimatePresence initial={false}>
                {usage === "team" ? (
                  <motion.div
                    animate={{ height: "auto", opacity: 1 }}
                    className="overflow-hidden"
                    exit={{ height: 0, opacity: 0 }}
                    initial={{ height: 0, opacity: 0 }}
                    transition={{
                      duration: reduced ? 0.1 : 0.28,
                      ease: TOUR_EASE,
                    }}
                  >
                    <p className="mt-2.5 rounded-[12px] bg-black/[0.04] px-4 py-3 text-[13px] leading-[1.45] text-(--tour-muted) dark:bg-white/[0.04] dark:text-[#b2b5c1]">
                      {t(
                        "Nice! You start solo at no cost. Whenever you want, I'll show you how to bring your team into the same space.",
                      )}
                    </p>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </Question>
          </motion.div>

          <motion.div {...tourStagger(3, reduced, 12)}>
            <Question label={t("And your company?")}>
              <BusinessCard
                checked={wantsBusiness}
                onToggle={() => setWantsBusiness((value) => !value)}
              />
            </Question>
          </motion.div>
        </div>
      }
      stepKey="about"
      title={
        titleTail ? (
          <>
            {titleHead}
            <br className="hidden lg:inline" /> {titleTail}
          </>
        ) : (
          titleHead
        )
      }
      total={total}
    />
  );
}

/** A question's label and its answers: 28 px above, 10 px between, as in the frame. */
function Question({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mt-7">
      <p className="mb-2.5 text-[13px] font-semibold leading-[1.45] text-(--tour-muted) dark:text-[#a4a4a4]">
        {label}
      </p>
      {children}
    </div>
  );
}

function UsageCard({
  faces,
  label,
  hint,
  selected,
  onPick,
}: {
  faces: readonly string[];
  label: string;
  hint: string;
  selected: boolean;
  onPick: () => void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a whole card that is one radio option, as drawn.
    <button
      aria-checked={selected}
      className={cn(
        "flex min-h-[170px] flex-col gap-1 rounded-[16px] border-[1.5px] px-4 pt-3.5 pb-4 text-left transition-[border-color,background-color] duration-200",
        selected
          ? "border-[#38b6ff] bg-[#38b6ff]/8 dark:bg-[#38b6ff]/10"
          : "border-(--tour-card-line) bg-(--tour-card) hover:border-(--tour-faint) dark:border-[#2c2c2c] dark:bg-[#222222]",
      )}
      onClick={onPick}
      role="radio"
      type="button"
    >
      <span className="flex h-[60px] items-start justify-between">
        <span className="relative h-[60px]">
          {faces.map((src, at) => (
            <img
              alt=""
              className={cn(
                "size-[60px] object-contain",
                at > 0 && "absolute top-0",
              )}
              key={src}
              src={src}
              style={at > 0 ? { left: at * 18 } : undefined}
            />
          ))}
        </span>
        <Mark checked={selected} size={20} />
      </span>
      <span className="mt-1.5 text-[15px] font-semibold leading-[1.45] text-(--tour-ink)">
        {label}
      </span>
      <span className="text-[13px] leading-[1.45] text-(--tour-muted) dark:text-[#a4a4a4]">
        {hint}
      </span>
    </button>
  );
}

/**
 * "I want Turno at my company". Nothing in it changes size when it is picked: both sentences share
 * one grid cell, so the card is always as tall as the longer one, and the stronger tint is a second
 * layer that fades in, because a browser cannot animate from one gradient to another.
 */
function BusinessCard({
  checked,
  onToggle,
}: {
  checked: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const line =
    "col-start-1 row-start-1 text-[13px] leading-[1.45] text-(--tour-muted) transition-opacity ease-out dark:text-[#a4a4a4]";
  // One sentence is gone before the other comes in, so the two are never read on top of each other.
  const comes = "opacity-100 delay-[120ms] duration-[240ms]";
  const goes = "opacity-0 duration-[120ms]";
  const tint =
    "pointer-events-none absolute -inset-[1.5px] rounded-[16px] border-[1.5px] border-transparent";
  return (
    // biome-ignore lint/a11y/useSemanticElements: a whole card that is one checkbox, as drawn.
    <button
      aria-checked={checked}
      aria-label={t("I want Turno at my company")}
      className="group relative flex w-full items-center gap-4 rounded-[16px] border-[1.5px] border-transparent py-4 pr-[18px] pl-4 text-left"
      onClick={onToggle}
      role="checkbox"
      type="button"
    >
      <span
        aria-hidden
        className={cn(
          tint,
          "[background:linear-gradient(90deg,rgba(56,181,255,0.07),rgba(158,107,255,0.07))_padding-box,linear-gradient(var(--tour-panel),var(--tour-panel))_padding-box,linear-gradient(90deg,rgba(56,181,255,0.45),rgba(158,107,255,0.45))_border-box]",
        )}
      />
      <span
        aria-hidden
        className={cn(
          tint,
          "transition-opacity duration-300 ease-out [background:linear-gradient(90deg,rgba(56,181,255,0.12),rgba(158,107,255,0.12))_padding-box,linear-gradient(var(--tour-panel),var(--tour-panel))_padding-box,linear-gradient(90deg,rgba(56,181,255,0.8),rgba(158,107,255,0.8))_border-box]",
          checked ? "opacity-100" : "opacity-0 group-hover:opacity-40",
        )}
      />
      <img
        alt=""
        className="relative size-[68px] shrink-0 object-contain"
        src={BUSINESS_FACE}
      />
      <span className="relative flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-[15px] font-semibold leading-[1.45] text-(--tour-ink)">
          {t("I want Turno at my company")}
        </span>
        <span className="grid">
          <span
            aria-hidden={checked}
            className={cn(line, checked ? goes : comes)}
          >
            {t(
              "Talking to the tools, teams and everything you already use, 24 hours a day. We set it up with you and stay close through the first weeks.",
            )}
          </span>
          <span
            aria-hidden={!checked}
            className={cn(line, checked ? comes : goes)}
          >
            {t(
              "Noted! We'll send you an email explaining how it works for your company. No strings attached. Tap again to undo.",
            )}
          </span>
        </span>
      </span>
      <span className="relative">
        <Mark checked={checked} size={22} />
      </span>
    </button>
  );
}

/** The round mark: an empty ring, or the selection blue with a white dot. */
function Mark({ checked, size }: { checked: boolean; size: number }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-full border-[1.5px] transition-colors duration-200",
        checked
          ? "border-[#38b6ff] bg-[#38b6ff]"
          : "border-(--tour-faint) bg-transparent dark:border-[#7d7d7d]",
      )}
      style={{ width: size, height: size }}
    >
      <motion.span
        animate={{ opacity: checked ? 1 : 0, scale: checked ? 1 : 0.4 }}
        className="size-2 rounded-full bg-white"
        initial={false}
        transition={{ duration: 0.18, ease: TOUR_EASE }}
      />
    </span>
  );
}
