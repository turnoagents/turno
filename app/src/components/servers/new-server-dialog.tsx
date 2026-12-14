import { IconArrowRight, IconCheck, IconX } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { chooseServerMutationOptions } from "@/lib/desktop/servers";
import { desktopShell } from "@/lib/desktop/shell";
import {
  type ClaimInstallStep,
  claimFailureHeadline,
  claimStateQueryOptions,
  isClaimLimit,
  localTime,
  openClaimQueryOptions,
} from "@/lib/servers/claims";
import { accountServerKeys } from "@/lib/servers/queries";
import { cn } from "@/lib/utils";

type StepLook = "todo" | "active" | "done" | "failed";

const outlineButton =
  "flex h-[34px] shrink-0 items-center rounded-[8px] border border-(--border-default) bg-(--bg-surface) px-[14px] font-medium text-(--text-strong) text-[13px] outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-ring";
const solidButton =
  "flex h-[34px] shrink-0 items-center gap-2 rounded-[8px] bg-(--bg-inverse) px-[14px] font-medium text-(--text-inverse) text-[13px] outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
const textButton =
  "rounded-[4px] font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/**
 * New server on another computer (#392, #815), as Figma draws it ("Servidores · novo servidor em
 * outro computador", 491:501503): three steps on one page. Have a Linux server, run this command,
 * watch it here.
 *
 * THE COMMAND IS READY WHEN THE WINDOW OPENS. The server makes the claim, not the screen, and the
 * one it made is kept while it is good (`openClaimQueryOptions`): closing and opening the window
 * again goes on watching the same installation instead of spending one of the five open claims.
 */
export function OtherComputerDialog({
  onOpenChange,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const desktop = desktopShell() !== null;
  const portuguese = !i18n.language.startsWith("en");
  const [copied, setCopied] = useState<"command" | "agent" | null>(null);
  const making = useQuery({ ...openClaimQueryOptions(), enabled: open });
  const claim = making.data ?? null;
  const state = useQuery({
    ...claimStateQueryOptions(claim?.claim ?? null),
    enabled: open && claim !== null,
  });
  const choose = useMutation(chooseServerMutationOptions(qc));

  const registered =
    state.data?.state === "registered" ? state.data.server : null;
  const installing: ClaimInstallStep | null =
    state.data?.state === "installing" ? state.data.step : null;
  const failed = state.data?.state === "failed" ? state.data : null;
  const expired = state.data?.state === "expired";
  const until = claim
    ? localTime(claim.expiresAt, portuguese ? "pt-BR" : "en-US")
    : "";

  // The Servers menu shows the new server as soon as it finishes registering (#103).
  useEffect(() => {
    if (registered) {
      void qc.invalidateQueries({ queryKey: accountServerKeys.all });
    }
  }, [qc, registered]);

  function close(next: boolean) {
    if (!next) {
      setCopied(null);
      choose.reset();
      // A command that did its job, or ran out, is not offered again.
      if (registered || expired || making.isError) {
        qc.removeQueries({ queryKey: openClaimQueryOptions().queryKey });
      }
    }
    onOpenChange(next);
  }

  async function copy(which: "command" | "agent") {
    if (!claim) return;
    const value = which === "command" ? claim.command : claim.commandForAgent;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(which);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      // A browser that refuses the clipboard still shows the text to copy by hand.
    }
  }

  function renew() {
    setCopied(null);
    void making.refetch();
  }

  function openServer(address: string) {
    if (desktop) {
      choose.mutate(address, { onSuccess: () => close(false) });
      return;
    }
    window.location.assign(address);
  }

  const arrived = installing !== null || failed !== null || registered !== null;

  return (
    <Dialog onOpenChange={close} open={open}>
      <DialogContent
        className="flex max-h-[calc(100svh-32px)] flex-col gap-[22px] overflow-y-auto rounded-[16px] border border-(--border-default) bg-(--bg-surface) px-[28px] pt-[28px] pb-[24px] shadow-[0_24px_48px_#0000002e] ring-0 max-sm:gap-[18px] max-sm:px-[18px] max-sm:pt-[22px] max-sm:pb-[18px] sm:max-w-[580px]"
        showCloseButton={false}
      >
        <header className="flex flex-col items-center gap-[8px] text-center">
          <span
            aria-hidden="true"
            className="relative size-[52px] shrink-0 overflow-hidden rounded-[11.7px] bg-linear-to-b from-white to-[#dce3ff]"
          >
            <img
              alt=""
              className="absolute top-[3.69%] -left-[15.57%] h-[184.15%] w-[145.88%] max-w-none object-cover"
              draggable={false}
              src="/brand/turno-espiando.png"
            />
          </span>
          <DialogTitle className="text-balance font-semibold text-(--text-strong) text-[19px] leading-[23px]">
            {t("New server on another computer")}
          </DialogTitle>
          <DialogDescription className="text-balance text-(--text-muted) text-[13.5px] leading-normal">
            {t(
              "Your agents on a server of yours, running 24 hours a day. Takes about 5 minutes.",
            )}
          </DialogDescription>
        </header>
        <button
          aria-label={t("Close")}
          className="absolute top-[14px] right-[14px] grid size-[30px] place-items-center rounded-full text-(--text-muted) outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => close(false)}
          type="button"
        >
          <IconX aria-hidden="true" className="size-4" stroke={1.75} />
        </button>

        <ol className="flex flex-col gap-[18px]">
          <Step
            look={arrived ? "done" : "todo"}
            number={1}
            title={t("Have a Linux server")}
          >
            {arrived ? null : (
              <>
                <ul className="flex flex-wrap gap-[6px]">
                  {[
                    t("Ubuntu 22.04 or 24.04"),
                    t("2 vCPU"),
                    t("4 GB of RAM"),
                    t("40 GB of disk"),
                    t("Ports 80 and 443 free"),
                  ].map((need) => (
                    <li
                      className="rounded-full bg-(--bg-muted) px-[9px] py-[4px] font-medium text-(--text-default) text-[12px] leading-[15px]"
                      key={need}
                    >
                      {need}
                    </li>
                  ))}
                </ul>
                {/* The page under this window is where Turno Cloud is chosen. */}
                <button
                  className={cn(
                    textButton,
                    "self-start text-left text-(--text-brand) text-[12.5px] leading-[15px]",
                  )}
                  onClick={() => close(false)}
                  type="button"
                >
                  {t(
                    "No server? Turno Cloud comes ready, with no command to run",
                  )}{" "}
                  <span aria-hidden="true">→</span>
                </button>
              </>
            )}
          </Step>

          <Step
            look={arrived ? "done" : "active"}
            number={2}
            title={t("Run this command as root")}
          >
            {registered ? null : claim ? (
              <>
                <CommandBlock
                  copied={copied}
                  disabled={expired || making.isFetching}
                  onCopy={copy}
                  value={claim.command}
                />
                <div className="flex items-center justify-between gap-[8px] text-[12.5px] leading-[15px]">
                  <span className="min-w-0 text-balance text-(--text-muted) tabular-nums">
                    {expired
                      ? t("This command has expired.")
                      : t("Works once. Expires at {{time}}.", { time: until })}
                  </span>
                  <button
                    className={cn(textButton, "shrink-0 text-(--text-strong)")}
                    data-testid="claim-new"
                    disabled={making.isFetching}
                    onClick={renew}
                    type="button"
                  >
                    {t("New command")}
                  </button>
                </div>
              </>
            ) : making.isError ? (
              <div className="flex flex-col items-start gap-[8px]">
                <p className="text-(--text-danger) text-[13px]" role="alert">
                  {isClaimLimit(making.error)
                    ? t(
                        "You already have five commands open. Wait for one to expire, or use one of them.",
                      )
                    : t("Couldn't create the command. Try again.")}
                </p>
                <button
                  className={outlineButton}
                  disabled={making.isFetching}
                  onClick={renew}
                  type="button"
                >
                  {t("Try again")}
                </button>
              </div>
            ) : (
              <div
                aria-label={t("Creating the command…")}
                className="h-[110px] w-full animate-pulse rounded-[10px] bg-(--bg-muted)"
                role="status"
              />
            )}
          </Step>

          <Step
            look={
              registered
                ? "done"
                : failed
                  ? "failed"
                  : installing
                    ? "active"
                    : "todo"
            }
            number={3}
            quiet={!arrived}
            title={t("Watch it here")}
          >
            {registered ? (
              <div
                className="flex items-center gap-[12px] rounded-[10px] bg-(--tint-success) px-[14px] py-[12px]"
                data-testid="claim-registered"
                role="status"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
                  <p className="text-pretty break-words font-semibold text-(--text-strong) text-[13.5px] leading-[16px]">
                    {t("{{name}} is connected", { name: registered.name })}
                  </p>
                  <p className="truncate text-(--text-muted) text-[12.5px] leading-[15px]">
                    {registered.address}
                  </p>
                </div>
                <span className="flex shrink-0 items-center gap-[6px] font-medium text-(--text-success) text-[12.5px]">
                  <span
                    aria-hidden="true"
                    className="size-[7px] rounded-full bg-current"
                  />
                  {t("On", { context: "server" })}
                </span>
              </div>
            ) : failed ? (
              <div
                className="flex flex-col gap-[3px] rounded-[10px] bg-(--tint-danger) px-[14px] py-[12px]"
                data-testid="claim-failed"
                role="alert"
              >
                <p
                  className="font-semibold text-(--text-danger) text-[13.5px] leading-[17px]"
                  data-testid="claim-failed-title"
                >
                  {claimFailureHeadline(failed.code, t)}
                </p>
                <p
                  className="text-(--text-default) text-[12.5px] leading-normal"
                  data-testid="claim-failed-detail"
                >
                  {/* The installer speaks Portuguese; the title above is already translated. */}
                  {portuguese && failed.message.trim() !== ""
                    ? `${failed.message.trim()} `
                    : null}
                  {t(
                    "Then run the same command again. It still works until {{time}}.",
                    { time: until },
                  )}
                </p>
              </div>
            ) : installing ? (
              <Progress step={installing} />
            ) : expired ? (
              <p
                className="text-(--text-muted) text-[13px] leading-[16px]"
                data-testid="claim-expired"
                role="status"
              >
                {t("Make a new command to continue.")}
              </p>
            ) : claim ? (
              <p
                className="flex items-center gap-[8px] text-(--text-muted) text-[13px] leading-[16px]"
                data-testid="claim-waiting"
                role="status"
              >
                <LiveDot />
                {t("Waiting for the command to run on your server…")}
              </p>
            ) : null}
          </Step>
        </ol>

        {choose.error ? (
          <p className="text-(--text-danger) text-[12.5px]" role="alert">
            {t("Couldn't switch servers. Try again.")}
          </p>
        ) : null}

        <footer className="flex items-center justify-end gap-[8px]">
          {registered || failed || expired || !claim ? null : (
            <p className="min-w-0 flex-1 text-(--text-muted) text-[12px] leading-[15px]">
              {t(
                "You can close this: the installation goes on and the server shows up in Servers.",
              )}
            </p>
          )}
          <button
            className={outlineButton}
            data-testid="claim-close"
            onClick={() => close(false)}
            type="button"
          >
            {t("Close")}
          </button>
          {registered ? (
            <button
              className={solidButton}
              disabled={choose.isPending}
              onClick={() => openServer(registered.address)}
              type="button"
            >
              {t("Open server")}
              <IconArrowRight
                aria-hidden="true"
                className="size-[14px]"
                stroke={2}
              />
            </button>
          ) : failed ? (
            <button
              className={solidButton}
              data-testid="claim-copy-again"
              onClick={() => void copy("command")}
              type="button"
            >
              {copied === "command" ? t("Copied") : t("Copy the command again")}
            </button>
          ) : null}
        </footer>
      </DialogContent>
    </Dialog>
  );
}

/** One of the three steps: the 22px circle, the title and what it holds while it is on. */
function Step({
  children,
  look,
  number,
  quiet = false,
  title,
}: {
  children: ReactNode;
  look: StepLook;
  number: number;
  /** The last step before anything arrived: its title waits too. */
  quiet?: boolean;
  title: string;
}) {
  return (
    <li className="flex items-start gap-[12px]" data-look={look}>
      <span
        aria-hidden="true"
        className={cn(
          "grid size-[22px] shrink-0 place-items-center rounded-full font-semibold text-[11.5px] leading-none tabular-nums",
          look === "todo" &&
            "border-[1.5px] border-(--border-default) text-(--text-muted)",
          look === "active" && "bg-(--bg-inverse) text-(--text-inverse)",
          look === "done" && "bg-(--tint-success) text-(--text-success)",
          look === "failed" && "bg-(--tint-danger) text-(--text-danger)",
        )}
      >
        {look === "done" ? (
          <IconCheck className="size-[12px]" stroke={2.5} />
        ) : look === "failed" ? (
          "!"
        ) : (
          number
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-[10px] pt-[2px]">
        <h3
          className={cn(
            "font-semibold text-[14px] leading-[17px]",
            quiet ? "text-(--text-muted)" : "text-(--text-strong)",
          )}
        >
          {title}
        </h3>
        {children}
      </div>
    </li>
  );
}

function LiveDot() {
  return (
    <span
      aria-hidden="true"
      className="size-[8px] shrink-0 animate-pulse rounded-full bg-(--text-brand) motion-reduce:animate-none"
    />
  );
}

/** What has arrived from the installer: received, installing, joining the account. */
function Progress({ step }: { step: ClaimInstallStep }) {
  const { t } = useTranslation();
  const at = step === "received" ? 0 : step === "installing" ? 1 : 2;
  const rows = [
    {
      done: t("Command received"),
      now: t("Command received. Checking the server"),
    },
    {
      done: t("Turno installed"),
      now: t("Installing Turno"),
      note: t("Takes 2 to 5 minutes"),
    },
    {
      done: t("Joined to your account"),
      now: t("Joining your account"),
    },
  ];
  return (
    <ul
      aria-live="polite"
      className="flex flex-col gap-[8px] text-[13px] leading-[16px]"
      data-step={step}
      data-testid="claim-installing"
    >
      {rows.map((row, index) => (
        <li
          className={cn(
            "flex items-center gap-[8px]",
            index < at && "text-(--text-default)",
            index === at && "font-medium text-(--text-strong)",
            index > at && "text-(--text-faint)",
          )}
          key={row.now}
        >
          {index < at ? (
            <IconCheck
              aria-hidden="true"
              className="-mr-px size-[11px] shrink-0 text-(--text-success)"
              stroke={2.75}
            />
          ) : index === at ? (
            <LiveDot />
          ) : (
            <span
              aria-hidden="true"
              className="size-[8px] shrink-0 rounded-full bg-(--border-default)"
            />
          )}
          <span>
            {index < at ? row.done : row.now}
            {index === at && row.note ? (
              <span className="font-normal text-(--text-muted) text-[12.5px]">
                {" · "}
                {row.note}
              </span>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The command, as a block with its own two ways to copy. A code block rather than an input: nothing
 * here is typed, and a field invites editing a line whose claim must stay exactly as it came.
 */
function CommandBlock({
  copied,
  disabled,
  onCopy,
  value,
}: {
  copied: "command" | "agent" | null;
  disabled: boolean;
  onCopy: (which: "command" | "agent") => void;
  value: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "overflow-hidden rounded-[10px] border border-(--border-default) bg-(--bg-sunken)",
        disabled && "opacity-50",
      )}
    >
      <div className="flex items-center gap-[14px] border-(--border-default) border-b px-[12px] py-[8px] text-[12px] leading-[15px]">
        {/* On a phone the label gives way so both copy buttons stay on one line. */}
        <span className="hidden flex-1 font-semibold text-(--text-muted) text-[10.5px] uppercase tracking-[0.63px] min-[480px]:inline">
          {t("Shell")}
        </span>
        <span className="flex-1 min-[480px]:hidden" />
        <button
          className={cn(textButton, "whitespace-nowrap text-(--text-default)")}
          data-testid="claim-copy-agent"
          disabled={disabled}
          onClick={() => onCopy("agent")}
          type="button"
        >
          {copied === "agent" ? t("Copied") : t("Copy for an AI agent")}
        </button>
        <button
          className={cn(textButton, "text-(--text-strong)")}
          data-testid="claim-copy"
          disabled={disabled}
          onClick={() => onCopy("command")}
          type="button"
        >
          {copied === "command" ? t("Copied") : t("Copy")}
        </button>
      </div>
      <pre
        className="max-h-40 overflow-auto whitespace-pre-wrap px-[12px] pt-[10px] pb-[12px] font-mono text-(--text-strong) text-[12px] leading-[1.65] [overflow-wrap:anywhere]"
        data-testid="claim-command"
      >
        <code>{value}</code>
      </pre>
    </div>
  );
}
