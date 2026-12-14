import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { computerStatusQueryOptions } from "@/lib/computers/queries";
import { useComputerControl } from "@/lib/computers/use-control";
import { icons } from "@/lib/icons";
import { queryClient } from "@/query-client";

/** The same ownership action appears in chat, the computer sidebar, and the full-size viewer. */
export function ComputerControlButton({
  computerId,
  onTakeControl,
  prominent = false,
}: {
  computerId: string;
  onTakeControl?: () => void;
  /** Take control drawn solid rather than outlined: where it is the one action offered, over the Bot's screen. */
  prominent?: boolean;
}) {
  const { control, busy, problem, change, refresh, someoneElse, reconnecting } =
    useComputerControl(computerId);
  const { t } = useTranslation();
  const status = useQuery(
    {
      ...computerStatusQueryOptions(computerId),
      enabled: Boolean(computerId),
      // A computer that is starting becomes ready on its own, and one the Bot wakes should stop
      // reading as off. Neither state is a dead end, so neither is fetched once and forgotten.
      refetchInterval: (query) => {
        const state = query.state.data?.state;
        return state === "starting"
          ? 3_000
          : state === "absent"
            ? 15_000
            : false;
      },
    },
    queryClient,
  );
  const [waited, setWaited] = useState(false);
  // Someone else's wheel is not the person's to hand back, and not theirs to take from under them either.
  const human = control?.holder === "human" && !someoneElse;
  /*
   * Before the first answer, and while reads keep failing, ownership is unknown. A disabled "Take
   * control" beside a red sentence read as a broken computer; the honest thing is a quiet line
   * saying the check is under way and input waits. The control returns when the server answers.
   *
   * A COMPUTER THAT IS OFF OR STILL STARTING IS NOT "CHECKING FOR EVER". The control read cannot
   * answer before there is a computer, so the status the screen already polls names that state and
   * the control strip stops claiming a check is in progress. If ownership still cannot be checked
   * once the computer is up, the check gets a deadline and a Try again instead of an endless line.
   */
  const computerState = status.data?.state;
  /** A computer that tried to start and can't: the screen's own card says why; no control to check. */
  const failed = computerState === "failed";
  const checking = !control && !problem && !failed;
  const waitingForComputer =
    checking && (computerState === "absent" || computerState === "starting");
  const stalled = checking && waited && !waitingForComputer;
  useEffect(() => {
    if (!checking || waitingForComputer) {
      setWaited(false);
      return;
    }
    const timer = window.setTimeout(() => setWaited(true), 8_000);
    return () => window.clearTimeout(timer);
  }, [checking, waitingForComputer]);
  return (
    <div
      className="flex flex-col items-start gap-1"
      data-reconnecting={reconnecting || undefined}
    >
      {failed ? (
        <span className="text-muted-foreground text-xs" role="status">
          {t("The computer can't start.")}
        </span>
      ) : waitingForComputer ? null : stalled ? (
        <Button
          onClick={() => void refresh?.()}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("Try again")}
        </Button>
      ) : (
        <Button
          size="sm"
          variant={human || prominent ? "default" : "outline"}
          disabled={
            busy ||
            control?.transitioning ||
            someoneElse ||
            (!control && !checking)
          }
          aria-busy={busy || control?.transitioning || checking}
          onClick={async () => {
            // With ownership still unknown, Take control asks for it and then takes it; the server
            // decides whether this person may. The calm status below says the check is under way.
            if (await change?.(human ? "release" : "take")) {
              if (!human) onTakeControl?.();
            }
          }}
        >
          {human ? t("Hand back") : t("Take control")}
        </Button>
      )}
      {waitingForComputer ? (
        <span
          className="flex flex-col gap-0.5 text-muted-foreground text-xs"
          data-testid="computer-control-waiting"
          role="status"
        >
          <span>
            {computerState === "absent"
              ? t(
                  "This computer is off. It starts when the agent next uses it.",
                )
              : t("Starting the computer. This can take a minute.")}
          </span>
          <span>{t("Input is paused until the computer is ready.")}</span>
        </span>
      ) : stalled ? (
        <span className="text-muted-foreground text-xs" role="status">
          {t("Couldn't check who has control.")}
        </span>
      ) : checking ? (
        <span
          className="flex flex-col gap-0.5 text-muted-foreground text-xs"
          data-testid="computer-control-checking"
          role="status"
        >
          <span>{t("Checking who has control…")}</span>
          <span>{t("Input is paused.")}</span>
        </span>
      ) : null}
      {control?.transitioning ? (
        <span className="text-xs text-muted-foreground" role="status">
          {t("Finishing the current action…")}
        </span>
      ) : null}
      {problem ? (
        <span className="max-w-64 text-xs text-destructive" role="alert">
          {t(problem)}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The header's way into the Computer: an icon that opens and closes it, with a dot when the
 * Computer wants the person. Taking and handing back control happen inside the Computer, where the
 * person can see what they are taking over; the Computer opens itself once for each new prompt.
 */
export function ComputerChatControls({
  computerId,
  noComputers = false,
  open,
  onOpenChange,
}: {
  computerId?: string;
  /**
   * This OpenBot has no computers for Bots (`useNoBotComputers`). The icon stays, because the
   * Computer it opens is where a person is told so, but nobody can hold a wheel that isn't there,
   * so who has control is not read: the server refuses it, once a second, for as long as a
   * conversation is open.
   */
  noComputers?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { control, someoneElse } = useComputerControl(
    computerId ?? "",
    Boolean(computerId) && !noComputers,
  );
  const needsYou = Boolean(
    control &&
      (control.requested ||
        (control.holder === "human" && !someoneElse) ||
        control.recoveryRequired ||
        control.secretWanted !== undefined),
  );
  const promptKey = needsYou
    ? `${computerId}:${control?.secretWanted ?? control?.request?.id ?? "human"}`
    : null;
  const shownPrompt = useRef<string | null>(null);
  useEffect(() => {
    if (shownPrompt.current === promptKey) return;
    shownPrompt.current = promptKey;
    // Surface each new prompt once; closing the Computer remains a real dismissal.
    if (promptKey) onOpenChange(true);
  }, [promptKey, onOpenChange]);
  return (
    <Button
      aria-expanded={open}
      aria-label={open ? t("Close Computer") : t("Open Computer")}
      className={open ? "relative bg-foreground/5" : "relative"}
      disabled={!computerId}
      onClick={() => onOpenChange(!open)}
      size="icon"
      variant="ghost"
    >
      <Icon
        className="text-(--icon-ink)"
        icon={icons.computer.panel}
        size={18}
      />
      {needsYou ? (
        <span
          aria-label={t("Needs you")}
          className="absolute top-1 right-1 size-2 rounded-full bg-amber-500 ring-2 ring-background"
          role="img"
        />
      ) : null}
    </Button>
  );
}
