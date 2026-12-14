import { IconArrowBackUp, IconPencil, IconSparkles } from "@tabler/icons-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChannelAvatar } from "@/components/channels/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { ApprovalDraft } from "@/lib/approvals";
import { cn } from "@/lib/utils";
import { AnsweredCard } from "./host-guard-card";

/**
 * The approval card for an email or a message the agent wrote (#800, #634; Figma 518:530353).
 *
 * The whole text is open on the card, and the person may change it before it goes: only the text
 * and the subject, since who it goes to and from which account stay as the agent's request has them
 * on the server. The frame is the host approval card's (3 px amber stripe, agent and "Waiting on
 * you", object block), so an email and a command never look like two different products.
 *
 * Sending is always "once": an edited text cannot be allowed for the conversation, because the next
 * one would be a different text.
 */
export function DraftApprovalCard({
  agentId,
  agentName,
  app,
  mark,
  account,
  draft,
  loading = false,
  answer,
  submitting = false,
  error = null,
  onSend,
  onDecline,
}: {
  agentId?: string;
  agentName: string;
  /** The app's name, translated: "Gmail", "WhatsApp". */
  app: string;
  mark?: React.ReactNode;
  /** Which of the person's accounts at the app, when known. */
  account?: string;
  draft?: ApprovalDraft;
  loading?: boolean;
  answer?: { label: string; tone: "positive" | "negative" };
  submitting?: boolean;
  error?: string | null;
  onSend: (edited?: { subject?: string; body: string }) => void;
  onDecline: () => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(draft?.subject ?? "");
  const [body, setBody] = useState(draft?.body ?? "");
  // The text arrives after the card is drawn: the editor starts from it, never from an empty field.
  const loadedRevision = useRef<string | undefined>(undefined);
  if (draft && loadedRevision.current !== draft.revision) {
    loadedRevision.current = draft.revision;
    setSubject(draft.subject ?? "");
    setBody(draft.body);
    setEditing(false);
  }
  const email = (draft?.kind ?? "email") === "email";
  const hasSubject = draft?.subject !== undefined;
  const changed =
    draft !== undefined &&
    (body !== draft.body || (hasSubject && subject !== draft.subject));
  const recipient = draft?.recipient || app;

  if (answer)
    return (
      <AnsweredCard
        agentName={agentName}
        answer={answer}
        objectName={recipient}
      />
    );

  const title = email
    ? t("{{agent}} wants to send an email", { agent: agentName })
    : t("{{agent}} wants to send a message", { agent: agentName });
  const from = email
    ? account
      ? t("Sent from your {{app}}, {{account}}", { app, account })
      : t("Sent from your {{app}}", { app })
    : t("Sent from your {{app}}, in your name", { app });
  const send = () =>
    onSend(changed ? { ...(hasSubject ? { subject } : {}), body } : undefined);

  return (
    <figure
      className="my-2 w-full max-w-2xl overflow-hidden rounded-xl border border-(--border-default) bg-(--bg-surface)"
      data-slot="draft-approval-card"
    >
      <div className="flex items-start">
        <div
          aria-hidden="true"
          className="w-[3px] shrink-0 self-stretch bg-(--status-away)"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 max-sm:p-3">
          <div className="flex items-center justify-between gap-3 max-sm:flex-col max-sm:items-start max-sm:gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {agentId ? (
                <span className="flex size-5 shrink-0 items-center justify-center">
                  <ChannelAvatar participantIds={[agentId]} size={20} />
                </span>
              ) : null}
              <p className="min-w-0 font-medium text-[14px] text-(--text-strong) leading-5">
                {title}
              </p>
            </div>
            <span className="flex h-5 shrink-0 items-center gap-2 rounded-[4px] bg-(--tint-warning) pr-1.5 pl-2 font-medium text-[11px] text-(--text-warning) leading-4 tracking-[0.02em]">
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-(--status-away) motion-safe:animate-pulse"
              />
              {t("Waiting on you")}
            </span>
          </div>

          {/* Who it goes to and from where: never editable here. */}
          <div className="overflow-hidden rounded-lg border border-(--border-default) bg-(--bg-sunken)">
            <div className="flex items-center gap-3 p-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-(--border-default) bg-(--bg-surface) text-(--icon-default)">
                {mark}
              </span>
              <div className="min-w-0 flex-1">
                <p
                  // Who it goes to is never cut on a phone: the Figma 390 card wraps it.
                  className="font-medium text-[14px] text-(--text-strong) leading-5 [overflow-wrap:anywhere] sm:truncate"
                  title={recipient}
                >
                  {recipient}
                </p>
                <p className="text-xs text-(--text-muted) leading-4 [overflow-wrap:anywhere]">
                  {from}
                </p>
              </div>
            </div>
            {hasSubject && !editing ? (
              <p className="border-(--border-default) border-t bg-(--bg-muted) px-3 py-2 text-[13px] leading-5 [overflow-wrap:anywhere]">
                <span className="text-(--text-muted)">{t("Subject:")} </span>
                <span className="font-medium text-(--text-strong)">
                  {draft?.subject}
                </span>
              </p>
            ) : null}
          </div>

          <div
            className={cn(
              "overflow-hidden rounded-[10px] bg-(--bg-sunken)",
              editing
                ? "border-[1.5px] border-(--text-strong)"
                : "border border-(--border-default)",
            )}
          >
            <div className="flex items-center gap-1.5 border-(--border-default) border-b px-3 py-2">
              <p className="min-w-0 flex-1 truncate font-semibold text-[10.5px] text-(--text-muted) uppercase leading-[13px] tracking-[0.06em]">
                {editing
                  ? email
                    ? t("Editing the email")
                    : t("Editing the message")
                  : email
                    ? t("Full email")
                    : t("Full message")}
              </p>
              {draft ? (
                editing ? (
                  <button
                    className="flex shrink-0 items-center gap-1.5 rounded-sm font-medium text-(--text-strong) text-xs leading-[15px] outline-none transition-opacity hover:opacity-70 focus-visible:ring-2 focus-visible:ring-(--border-focus) disabled:opacity-40"
                    disabled={!changed || submitting}
                    onClick={() => {
                      setSubject(draft.subject ?? "");
                      setBody(draft.body);
                    }}
                    type="button"
                  >
                    <IconArrowBackUp
                      aria-hidden="true"
                      className="size-3.5 text-(--icon-default)"
                      stroke={1.75}
                    />
                    {t("Back to the original")}
                  </button>
                ) : (
                  <button
                    className="flex shrink-0 items-center gap-1.5 rounded-sm font-medium text-(--text-strong) text-xs leading-[15px] outline-none transition-opacity hover:opacity-70 focus-visible:ring-2 focus-visible:ring-(--border-focus)"
                    disabled={submitting}
                    onClick={() => setEditing(true)}
                    type="button"
                  >
                    <IconPencil
                      aria-hidden="true"
                      className="size-3.5 text-(--icon-default)"
                      stroke={1.75}
                    />
                    {t("Edit")}
                  </button>
                )
              ) : null}
            </div>
            {editing && hasSubject ? (
              <label className="flex items-baseline gap-1 border-(--border-default) border-b px-3 py-2.5 text-[13px] leading-5">
                <span className="shrink-0 text-(--text-muted)">
                  {t("Subject:")}
                </span>
                <input
                  aria-label={t("Email subject")}
                  className="min-w-0 flex-1 bg-transparent font-medium text-(--text-strong) outline-none"
                  disabled={submitting}
                  onChange={(event) => setSubject(event.target.value)}
                  value={subject}
                />
              </label>
            ) : null}
            <div className="px-3 py-2.5">
              {!draft ? (
                <div aria-hidden="true" className="space-y-2 py-1">
                  <Skeleton className="h-3.5 w-1/3" />
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-3.5 w-4/5" />
                </div>
              ) : editing ? (
                <GrowingText
                  disabled={submitting}
                  label={email ? t("Email text") : t("Message text")}
                  onChange={setBody}
                  value={body}
                />
              ) : (
                <p className="m-0 whitespace-pre-wrap text-[13.5px] text-(--text-strong) leading-[21px] [overflow-wrap:anywhere]">
                  {body}
                </p>
              )}
            </div>
          </div>

          {editing ? (
            <p className="flex items-start gap-2 px-0.5 pt-px text-xs text-(--text-muted) leading-4">
              <IconSparkles
                aria-hidden="true"
                className="size-3.5 shrink-0 text-(--icon-default)"
                stroke={1.75}
              />
              {t(
                "{{agent}} learns from what you change. See and delete it in Knowledge › Memory.",
                { agent: agentName },
              )}
            </p>
          ) : null}

          {error ? (
            <p className="text-(--text-danger) text-sm" role="alert">
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2">
            <Button
              className="h-9 text-[13px] max-sm:flex-1"
              disabled={submitting}
              onClick={() => {
                if (!editing) return onDecline();
                setSubject(draft?.subject ?? "");
                setBody(draft?.body ?? "");
                setEditing(false);
              }}
              variant="outline"
            >
              {editing ? t("Cancel editing") : t("Decline")}
            </Button>
            <Button
              className="h-9 text-[13px] max-sm:flex-1"
              disabled={
                submitting || loading || !draft || body.trim().length === 0
              }
              onClick={send}
            >
              {editing && changed ? t("Send with your edits") : t("Send")}
            </Button>
          </div>
        </div>
      </div>
    </figure>
  );
}

/** A text box that grows with what is written in it, as the Figma draws the whole text open. */
function GrowingText({
  value,
  onChange,
  label,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again on every change of the text.
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      aria-label={label}
      // The person chose to edit: the caret goes to the text at once.
      // biome-ignore lint/a11y/noAutofocus: opened by the person's own click on Edit.
      autoFocus
      className="m-0 block max-h-[60vh] w-full resize-none overflow-y-auto bg-transparent p-0 text-[13.5px] text-(--text-strong) leading-[21px] outline-none"
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      ref={ref}
      rows={1}
      value={value}
    />
  );
}
