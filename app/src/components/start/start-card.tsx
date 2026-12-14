import {
  IconBolt,
  IconCheck,
  IconDeviceMobile,
  IconLock,
  IconPower,
  IconRobot,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import {
  type ComponentType,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/marks/brand-mark";
import { PhoneConnectDialog } from "@/components/phone/phone-connect-dialog";
import { Button } from "@/components/ui/button";
import type { PhoneConnectState } from "@/lib/phone-connect";
import type { StartProgress, StartStep, StartStepId } from "@/lib/start-steps";
import { cn } from "@/lib/utils";

/**
 * "Para os seus agentes começarem": a checklist under the welcome, one row per step with its own
 * button, dimmed with the reason while a step has to wait for another. The progress bar has one
 * segment per step. The card itself is not drawn once every step is done (the caller decides).
 */

type Row = {
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  /** Official marks shown after the sentence, so the step says which services it is about. */
  marks?: { id: string; name: string }[];
};

const ROWS: Record<StartStepId, Row> = {
  plan: { icon: IconPower },
  agents: { icon: IconRobot },
  ai: {
    icon: IconBolt,
    marks: [
      { id: "claude", name: "Claude" },
      { id: "openai", name: "OpenAI" },
      { id: "gemini", name: "Gemini" },
    ],
  },
  phone: { icon: IconDeviceMobile },
};

export function StartCard({
  progress,
  phone = { status: "waiting" },
  onResolved,
}: {
  progress: StartProgress;
  /** The live phone state; #302 feeds it later. Defaults to the honest "waiting". */
  phone?: PhoneConnectState;
  /**
   * The third step was resolved (#504): the phone connected, or the person chose "Maybe later".
   * The Home opens the celebration and saves it; a card drawn on its own simply hides as before.
   */
  onResolved?: (
    choice: { kind: "connected"; deviceName?: string } | { kind: "later" },
  ) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [later, setLater] = useState(false);
  const toldConnected = useRef(false);

  // The phone can connect while this card is open; the resolution is announced once.
  useEffect(() => {
    if (phone.status !== "connected" || toldConnected.current) return;
    toldConnected.current = true;
    onResolved?.({
      kind: "connected",
      ...(phone.deviceName ? { deviceName: phone.deviceName } : {}),
    });
  }, [onResolved, phone.deviceName, phone.status]);
  /*
   * The third step's fact is the phone. Until #302 is wired, `phone.status` is the only source
   * that can mark it done; the progress still comes from the session for the other two.
   */
  const steps = progress.steps.map((step) =>
    step.id === "phone" && phone.status === "connected"
      ? { ...step, done: true }
      : step,
  );
  const doneCount = steps.filter((step) => step.done).length;
  if (later) return null;

  const copy: Record<
    StartStepId,
    { title: string; text: string; action: ReactNode }
  > = {
    plan: {
      title: t("Turn on your agents"),
      text: t("With a plan, your agents start working."),
      action: null,
    },
    agents: {
      title: t("Choose your agents"),
      text: t("A ready start. You change everything later."),
      action: (
        <Button
          render={<Link search={{ tab: "ready" }} to="/bots" />}
          size="sm"
          variant="outline"
        >
          {t("See agents")}
        </Button>
      ),
    },
    ai: {
      title: t("Connect your AI"),
      text: t("The AI is what lets your agents think and answer."),
      action: (
        <Button render={<Link to="/settings/ai" />} size="sm" variant="outline">
          {t("Connect")}
        </Button>
      ),
    },
    phone: {
      title: t("Connect your phone"),
      text: t("Use Turno away from home."),
      action: (
        <div className="flex shrink-0 items-center gap-1">
          <Button
            onClick={() => {
              onResolved?.({ kind: "later" });
              setLater(true);
            }}
            size="sm"
            variant="ghost"
          >
            {t("Maybe later")}
          </Button>
          <Button onClick={() => setOpen(true)} size="sm" variant="outline">
            {t("Connect")}
          </Button>
        </div>
      ),
    },
  };
  const waitText = {
    plan: t("It's the step after the plan."),
    ai: t("Opens after the AI: it signs in with the same account."),
  };

  return (
    <section
      aria-labelledby="start-card-title"
      className="w-full overflow-hidden rounded-xl border border-border bg-card text-card-foreground dark:border-transparent"
      data-testid="start-card"
    >
      <div className="flex items-baseline justify-between gap-3 px-4 pt-3.5">
        <h2 className="font-semibold text-sm" id="start-card-title">
          {t("To get your agents started")}
        </h2>
        <span
          className="whitespace-nowrap text-muted-foreground text-xs tabular-nums"
          data-testid="start-card-count"
        >
          {t("{{done}} of {{total}}", {
            done: doneCount,
            total: progress.total,
          })}
        </span>
      </div>
      {/* One segment per step; the number beside the title says the same in words. */}
      <div aria-hidden="true" className="mt-3 flex gap-1 px-4 pb-3.5">
        {steps.map((step) => (
          <span
            className={cn(
              "h-1 flex-1 rounded-full",
              step.done ? "bg-primary" : "bg-foreground/15",
            )}
            key={step.id}
          />
        ))}
      </div>
      <ul className="m-0 list-none border-border border-t p-0">
        {steps.map((step) => (
          <StepRow
            key={step.id}
            step={step}
            text={
              step.waitingFor ? waitText[step.waitingFor] : copy[step.id].text
            }
            title={copy[step.id].title}
            action={copy[step.id].action}
          />
        ))}
      </ul>
      <PhoneConnectDialog onOpenChange={setOpen} open={open} phone={phone} />
    </section>
  );
}

function StepRow({
  step,
  title,
  text,
  action,
}: {
  step: StartStep;
  title: string;
  text: string;
  action: ReactNode;
}) {
  const { t } = useTranslation();
  const row = ROWS[step.id];
  const Glyph = step.done ? IconCheck : step.waitingFor ? IconLock : row.icon;
  const waiting = step.waitingFor !== undefined;
  return (
    <li
      className="flex items-start gap-3 border-border border-b px-4 py-3 last:border-b-0"
      data-state={step.done ? "done" : waiting ? "waiting" : "open"}
      data-step={step.id}
    >
      <span
        className={cn(
          "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full",
          step.done
            ? "bg-primary text-primary-foreground"
            : "text-muted-foreground",
        )}
      >
        <Glyph aria-hidden className="size-4" />
      </span>
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-3 gap-y-2",
          waiting && "opacity-60",
        )}
      >
        <div className="min-w-0 flex-1 basis-48">
          <p className="font-medium text-sm leading-snug text-balance">
            {title}
            {step.done ? <span className="sr-only"> · {t("Done")}</span> : null}
          </p>
          {step.done ? null : (
            <p className="mt-0.5 text-muted-foreground text-xs leading-snug">
              {text}
            </p>
          )}
          {step.done || waiting || !row.marks ? null : (
            <span className="mt-2 flex items-center gap-1.5">
              {row.marks.map((mark) => (
                <span
                  className="inline-flex"
                  data-brand={mark.id}
                  key={mark.id}
                >
                  <BrandMark className="size-4" id={mark.id} name={mark.name} />
                </span>
              ))}
            </span>
          )}
        </div>
        {step.done || waiting ? null : <div className="shrink-0">{action}</div>}
      </div>
    </li>
  );
}
