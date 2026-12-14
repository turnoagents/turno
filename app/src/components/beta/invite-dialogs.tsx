import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  approveWaitlistEntryMutationOptions,
  removeBetaInviteMutationOptions,
  resendBetaInviteMutationOptions,
} from "@/lib/beta/mutations";
import type {
  BetaInvite,
  InviteOutcome,
  WaitlistEntry,
} from "@/lib/beta/queries";
import { queryClient } from "@/query-client";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type InviteFlow =
  | { kind: "approve"; entry: WaitlistEntry }
  | { kind: "resend"; invite: BetaInvite };

/**
 * Approving a waitlist entry and resending an invitation are the same act with two names: the server
 * mints a new single-use token and tries the one mail transport. So they share one dialog, and the
 * result is the same dialog's second half — saying whether the message left, and offering the link
 * when it did not.
 */
export function InviteDialog({
  flow,
  onClose,
  onSent,
}: {
  flow: InviteFlow;
  onClose: () => void;
  /** Called when the person closes a result, so the page can say the outcome once more. */
  onSent?: (outcome: InviteOutcome) => void;
}) {
  const { t } = useTranslation();
  const [typedEmail, setTypedEmail] = useState(
    flow.kind === "approve" ? (flow.entry.email ?? "") : "",
  );
  const [result, setResult] = useState<InviteOutcome | null>(null);
  const [copied, setCopied] = useState(false);
  const approve = useMutation(approveWaitlistEntryMutationOptions(queryClient));
  const resend = useMutation(resendBetaInviteMutationOptions(queryClient));
  const pending = approve.isPending || resend.isPending;
  const error = approve.error ?? resend.error;
  /** Older company forms carry no address; approving one has to ask for it. */
  const needsEmail = flow.kind === "approve" && !flow.entry.email;
  const target =
    result?.invite.email ??
    (flow.kind === "approve"
      ? (flow.entry.email ?? typedEmail.trim())
      : flow.invite.email);
  const canSubmit = !needsEmail || EMAIL.test(typedEmail.trim());
  const linkId = useId();

  const close = () => {
    if (pending) return;
    onClose();
  };

  const submit = () => {
    if (pending || !canSubmit) return;
    if (flow.kind === "approve")
      approve.mutate(
        {
          id: flow.entry.id,
          ...(needsEmail ? { email: typedEmail.trim() } : {}),
        },
        { onSuccess: setResult },
      );
    else resend.mutate({ email: flow.invite.email }, { onSuccess: setResult });
  };

  if (result) {
    const sent = result.delivery.sent;
    const failed = result.delivery.error === "email_failed";
    return (
      <Dialog
        onOpenChange={(next) => {
          if (!next) {
            onSent?.(result);
            onClose();
          }
        }}
        open
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {sent ? t("Invite sent") : t("Invite ready")}
            </DialogTitle>
            <DialogDescription>
              {sent
                ? t("Invite sent to {{email}}.", {
                    email: result.invite.email,
                  })
                : failed
                  ? t(
                      "The email couldn't be sent. Copy the link and send it to {{email}}.",
                      { email: result.invite.email },
                    )
                  : t(
                      "Email delivery isn't set up. Copy the link and send it to {{email}}.",
                      { email: result.invite.email },
                    )}
            </DialogDescription>
          </DialogHeader>
          {!sent && result.delivery.link ? (
            <DialogBody>
              <Field>
                <FieldLabel htmlFor={linkId}>{t("Invitation link")}</FieldLabel>
                <div className="flex flex-col items-start gap-2">
                  <Textarea
                    aria-label={t("Invitation link")}
                    className="min-h-16 resize-none break-all font-mono text-xs"
                    id={linkId}
                    onFocus={(event) => event.currentTarget.select()}
                    readOnly
                    rows={3}
                    value={result.delivery.link}
                  />
                  <Button
                    onClick={() => {
                      void navigator.clipboard
                        ?.writeText(result.delivery.link ?? "")
                        .then(() => setCopied(true))
                        .catch(() => setCopied(false));
                    }}
                    type="button"
                    variant="outline"
                  >
                    {copied ? t("Copied") : t("Copy link")}
                  </Button>
                </div>
              </Field>
            </DialogBody>
          ) : null}
          <DialogFooter>
            <Button
              onClick={() => {
                onSent?.(result);
                onClose();
              }}
              type="button"
            >
              {t("Done")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) close();
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {flow.kind === "approve"
              ? t("Send invite")
              : t("Resend invitation")}
          </DialogTitle>
          <DialogDescription>
            {needsEmail
              ? t("This entry has no email address. Give one to approve it.")
              : flow.kind === "approve"
                ? t(
                    "This sends a single-use invitation to {{email}}. The current link, if any, stops working.",
                    { email: target },
                  )
                : t(
                    "This creates a new link for {{email}}. The current link stops working.",
                    { email: target },
                  )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {needsEmail ? (
            <Field>
              <FieldLabel htmlFor={`${linkId}-email`}>
                {t("Email address")}
              </FieldLabel>
              <Input
                autoFocus
                id={`${linkId}-email`}
                onChange={(event) => setTypedEmail(event.target.value)}
                placeholder="name@company.com"
                type="email"
                value={typedEmail}
              />
            </Field>
          ) : null}
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button
            disabled={pending}
            onClick={close}
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={pending || !canSubmit}
            onClick={submit}
            type="button"
          >
            {pending
              ? t("Sending…")
              : flow.kind === "approve"
                ? t("Send invite")
                : t("Resend")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Taking an address off the guest list. The account, if one was created, is not touched: the list
 * decides who may create one, not who already has one.
 */
export function RemoveInviteDialog({
  invite,
  onClose,
  onRemoved,
}: {
  invite: BetaInvite;
  onClose: () => void;
  onRemoved: (email: string) => void;
}) {
  const { t } = useTranslation();
  const remove = useMutation(removeBetaInviteMutationOptions(queryClient));
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && !remove.isPending) {
          remove.reset();
          onClose();
        }
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Remove invitation")}</DialogTitle>
          <DialogDescription>
            {t(
              "Remove {{email}} from the guest list? The invitation link stops working. An account they already created stays.",
              { email: invite.email },
            )}
          </DialogDescription>
        </DialogHeader>
        {remove.error ? (
          <DialogBody>
            <p className="text-destructive text-sm" role="alert">
              {remove.error.message}
            </p>
          </DialogBody>
        ) : null}
        <DialogFooter>
          <Button
            disabled={remove.isPending}
            onClick={() => {
              remove.reset();
              onClose();
            }}
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={remove.isPending}
            onClick={() =>
              remove.mutate(
                { email: invite.email },
                {
                  onSuccess: () => {
                    onRemoved(invite.email);
                    onClose();
                  },
                },
              )
            }
            type="button"
            variant="destructive"
          >
            {remove.isPending ? t("Removing…") : t("Remove")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
