import { IconCheck, IconX } from "@tabler/icons-react";
import type { TFunction } from "i18next";
import { motion, useReducedMotion } from "motion/react";
import type * as React from "react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import {
  ProviderIcon,
  type ProviderMark,
} from "@/components/brand/provider-icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import i18n from "@/i18n";
import { cn } from "@/lib/utils";

/** One face in the celebration's header, and one name in the team row. */
export type CelebrationAgent = {
  id: string;
  name: string;
  seed: string;
  imageUrl?: string | null;
};

/** The working AI account, as the summary row names it. */
export type CelebrationProvider = {
  mark: ProviderMark;
  name: string;
  /** The vendor's ink, for the marks that are drawn in one colour. */
  tone?: string;
} | null;

/** How the third onboarding step was resolved (#503, #504). */
export type CelebrationPhone =
  | { kind: "connected"; deviceName?: string }
  | { kind: "later" };

/**
 * What a person sees when the first-run card is finished (#504): the team that is ready, the three
 * steps in words, and the way into the short tour. It opens once — the Home owns that fact and
 * writes it to the server before drawing this — and never claims more than the session knows.
 *
 * ON A PHONE IT IS A BOTTOM SHEET, the same content, with the primary action first and 44px targets.
 */
export function OnboardingCelebration({
  open,
  onOpenChange,
  name,
  agents,
  provider,
  phone,
  onTour,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The person's first name, or null when the account carries none. */
  name: string | null;
  agents: readonly CelebrationAgent[];
  provider: CelebrationProvider;
  phone: CelebrationPhone;
  /** Close the pop-up and start the tour on the Home. */
  onTour: () => void;
}) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const reduce = useReducedMotion();
  const title = name
    ? t("Everything is ready, {{name}}!", { name })
    : t("Everything is ready!");

  const body = (
    <OnboardingCelebrationBody
      agents={agents}
      mobile={mobile}
      name={title}
      onClose={() => onOpenChange(false)}
      onTour={onTour}
      phone={phone}
      provider={provider}
      reduceMotion={reduce === true}
      t={t}
    />
  );

  if (mobile) {
    return (
      <Sheet onOpenChange={onOpenChange} open={open}>
        <SheetContent
          className="max-h-[92dvh] gap-0 rounded-t-2xl border-x-0 border-b-0 p-0"
          data-testid="onboarding-celebration"
          showCloseButton={false}
          side="bottom"
        >
          <SheetTitle className="sr-only">{title}</SheetTitle>
          {body}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="w-[calc(100%-2rem)] max-w-[560px] gap-0 overflow-hidden rounded-2xl border-border p-0 duration-200 data-ending-style:scale-[0.96] data-starting-style:scale-[0.96]"
        data-testid="onboarding-celebration"
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {body}
      </DialogContent>
    </Dialog>
  );
}

function OnboardingCelebrationBody({
  agents,
  mobile,
  name,
  onClose,
  onTour,
  phone,
  provider,
  reduceMotion,
  t,
}: {
  agents: readonly CelebrationAgent[];
  mobile: boolean;
  name: string;
  onClose: () => void;
  onTour: () => void;
  phone: CelebrationPhone;
  provider: CelebrationProvider;
  reduceMotion: boolean;
  t: TFunction;
}) {
  return (
    <div className="flex flex-col">
      <div
        className={cn(
          "relative overflow-hidden bg-bg-selected",
          mobile ? "h-[172px]" : "h-[184px]",
        )}
      >
        {mobile ? (
          <span
            aria-hidden
            className="absolute top-2 left-1/2 h-1 w-9 -translate-x-1/2 rounded-full bg-(--border-strong)"
          />
        ) : null}
        <Confetti reduceMotion={reduceMotion} />
        <div
          className={cn(
            "absolute inset-x-0 flex items-start justify-center",
            mobile ? "top-[48.5px] gap-[14px]" : "top-[52.5px] gap-5",
          )}
        >
          {agents.slice(0, 4).map((agent) => (
            <div
              className="flex w-16 min-w-0 flex-col items-center gap-2"
              key={agent.id}
            >
              <AgentFace
                imageUrl={agent.imageUrl}
                name={agent.name}
                seed={agent.seed}
                size={64}
              />
              <span className="max-w-full truncate font-medium text-xs text-foreground">
                {agent.name}
              </span>
            </div>
          ))}
        </div>
        <button
          aria-label={t("Close")}
          className="absolute top-3 right-3 grid size-8 place-items-center rounded-lg bg-card text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onClose}
          type="button"
        >
          <IconX aria-hidden className="size-4" />
        </button>
      </div>

      <div
        className={cn(
          "flex flex-col items-center gap-5",
          mobile ? "px-4 pt-6 pb-7" : "px-8 pt-7 pb-6",
        )}
      >
        <div className="flex flex-col items-center gap-2">
          <h2
            className={cn(
              "text-center font-semibold text-(--text-strong)",
              mobile ? "text-[22px] leading-[28px]" : "text-2xl leading-[32px]",
            )}
          >
            {name}
          </h2>
          <p className="text-center text-muted-foreground text-sm leading-[21px]">
            {t(
              "Your team can start working. Ask for what you need, the agents do it, and anything sensitive waits for your OK.",
            )}
          </p>
        </div>

        <div className="w-full overflow-hidden rounded-xl border border-border">
          <SummaryRow
            detail={
              agents.length > 0
                ? new Intl.ListFormat(
                    i18n.language?.startsWith("en") ? "en" : "pt-BR",
                    { style: "long", type: "conjunction" },
                  ).format(agents.slice(0, 4).map((agent) => agent.name))
                : t("No agents yet")
            }
            done
            label={t("Your team")}
          />
          <SummaryRow
            detail={
              provider ? (
                <span className="flex min-w-0 items-center gap-1.5">
                  <ProviderIcon
                    className={provider.tone}
                    provider={provider.mark}
                    size={16}
                  />
                  <span className="truncate">{provider.name}</span>
                </span>
              ) : (
                t("Connected")
              )
            }
            done
            label={t("AI connected")}
          />
          <SummaryRow
            detail={
              phone.kind === "connected"
                ? (phone.deviceName ?? t("Connected"))
                : t("Later, in Settings")
            }
            done={phone.kind === "connected"}
            label={t("Phone")}
          />
        </div>

        <p className="text-center font-medium text-[13px] text-(--text-default)">
          {t("Want to see in 1 minute what you can do?")}
        </p>

        <div
          className={cn(
            "flex w-full",
            mobile ? "flex-col-reverse gap-2" : "flex-row gap-3",
          )}
        >
          <Button
            /* 44px and its own line on a phone; a real secondary, not the page's dark strip. */
            className={cn(mobile ? "min-h-11 w-full" : "h-10 flex-1")}
            onClick={onClose}
            variant={mobile ? "outline" : "secondary"}
          >
            {t("Explore on my own")}
          </Button>
          <Button
            className={cn(mobile ? "min-h-11 w-full" : "h-10 flex-1")}
            onClick={() => {
              onClose();
              onTour();
            }}
          >
            {t("Show me how it works")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function SummaryRow({
  detail,
  done,
  label,
}: {
  detail: React.ReactNode;
  done: boolean;
  label: string;
}) {
  return (
    <div className="flex min-h-11 items-center gap-3 border-border border-t px-4 py-3 first:border-t-0">
      {done ? (
        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-status-online text-white">
          <IconCheck aria-hidden className="size-3" strokeWidth={3} />
        </span>
      ) : (
        <span
          aria-hidden
          className="size-5 shrink-0 rounded-full border border-(--border-strong) border-dashed"
        />
      )}
      <span className="min-w-0 flex-1 text-sm font-medium text-foreground">
        {label}
      </span>
      <span className="min-w-0 max-w-[58%] text-right text-[13px] text-muted-foreground">
        {detail}
      </span>
    </div>
  );
}

/**
 * The twelve confetti of the design: 6px pieces in the chart tints and the brand violet, placed
 * where the Figma places them. They fall once on arrival (900 ms); a reduced-motion screen gets
 * them already in place.
 */
const CONFETTI = [
  { color: "bg-brand-violet", left: "10.7%", shape: "rect", top: "21.7%" },
  { color: "bg-chart-1", left: "21.4%", shape: "dot", top: "65.2%" },
  { color: "bg-chart-3", left: "83.9%", shape: "rect", top: "19.6%" },
  { color: "bg-chart-2", left: "89.3%", shape: "dot", top: "69.6%" },
  { color: "bg-status-away", left: "6.1%", shape: "rect", top: "60.9%" },
  { color: "bg-chart-4", left: "75%", shape: "rect", top: "81.5%" },
  { color: "bg-brand-violet", left: "26.8%", shape: "dot", top: "15.2%" },
  { color: "bg-chart-5", left: "67.9%", shape: "rect", top: "14.1%" },
  { color: "bg-status-info", left: "16.1%", shape: "dot", top: "83.7%" },
  { color: "bg-chart-3", left: "92.9%", shape: "dot", top: "45.7%" },
  { color: "bg-chart-1", left: "78.6%", shape: "rect", top: "52.2%" },
  { color: "bg-status-away", left: "31.4%", shape: "dot", top: "81.5%" },
] as const;

function Confetti({ reduceMotion }: { reduceMotion: boolean }) {
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0">
      {CONFETTI.map((piece, index) => (
        <motion.span
          animate={{ opacity: 1, y: 0 }}
          className={cn(
            "absolute block size-1.5",
            piece.color,
            piece.shape === "dot" ? "rounded-full" : "rounded-[2px]",
          )}
          initial={reduceMotion ? false : { opacity: 0, y: -18 }}
          key={`${piece.left}-${piece.top}`}
          style={{
            left: piece.left,
            top: piece.top,
            rotate:
              piece.shape === "dot" ? undefined : `${index % 2 ? 30 : -20}deg`,
          }}
          transition={{
            delay: index * 0.025,
            duration: 0.9,
            ease: "easeOut",
          }}
        />
      ))}
    </span>
  );
}
