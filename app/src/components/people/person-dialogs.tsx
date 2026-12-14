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
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  createPersonMutationOptions,
  invitePersonMutationOptions,
} from "@/lib/people/mutations";
import { inviteErrorKey } from "@/lib/people/invite-error";
import type { Invitation, NewPerson } from "@/lib/people/mutations";
import type { Person } from "@/lib/people/queries";
import { queryClient } from "@/query-client";

/**
 * The role switch inside the two forms.
 *
 * The list already draws an administrator as a switch, so the question reads the same when somebody
 * is created as when somebody is changed: off is a person, on is an administrator.
 */
function RoleField({
  admin,
  disabled,
  onChange,
}: {
  admin: boolean;
  disabled: boolean;
  onChange: (admin: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor={id}>{t("Administrator")}</FieldLabel>
        <FieldDescription>
          {t("Can manage people, settings and every agent.")}
        </FieldDescription>
      </FieldContent>
      <Switch
        aria-label={t("Administrator")}
        checked={admin}
        disabled={disabled}
        id={id}
        onCheckedChange={onChange}
      />
    </Field>
  );
}

/** Add somebody without an email: they sign in through the deployment's identity provider. */
export function CreatePersonDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (person: Person) => void;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [admin, setAdmin] = useState(false);
  const create = useMutation(createPersonMutationOptions(queryClient));

  const canSubmit = name.trim().length > 0 && email.trim().length > 0;

  const close = () => {
    if (create.isPending) return;
    create.reset();
    setName("");
    setEmail("");
    setAdmin(false);
    onOpenChange(false);
  };

  return (
    <Dialog
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Create a person")}</DialogTitle>
          <DialogDescription>
            {t(
              "Add someone to this deployment. They sign in with the deployment's identity provider.",
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canSubmit || create.isPending) return;
            const person: NewPerson = {
              name: name.trim(),
              email: email.trim(),
              role: admin ? "admin" : "user",
            };
            create.mutate(person, {
              onSuccess: (created) => {
                onCreated(created);
                close();
              },
            });
          }}
        >
          <DialogBody>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor={`${formId}-name`}>{t("Name")}</FieldLabel>
                <Input
                  autoComplete="name"
                  id={`${formId}-name`}
                  onChange={(event) => {
                    setName(event.target.value);
                    create.reset();
                  }}
                  required
                  value={name}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-email`}>
                  {t("Email")}
                </FieldLabel>
                <Input
                  autoComplete="email"
                  id={`${formId}-email`}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    create.reset();
                  }}
                  required
                  type="email"
                  value={email}
                />
              </Field>
              <RoleField
                admin={admin}
                disabled={create.isPending}
                onChange={(next) => {
                  setAdmin(next);
                  create.reset();
                }}
              />
            </FieldGroup>
            {create.error ? (
              <p className="text-destructive text-sm" role="alert">
                {create.error.message}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button onClick={close} type="button" variant="ghost">
              {t("Cancel")}
            </Button>
            <Button disabled={!canSubmit || create.isPending} type="submit">
              {create.isPending ? t("Creating…") : t("Create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Invite somebody with a one-time link, shown once and never stored by this screen. */
export function InvitePersonDialog({
  open,
  onOpenChange,
  onInvited,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInvited: (invitation: Invitation) => void;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [email, setEmail] = useState("");
  const [admin, setAdmin] = useState(false);
  const [sent, setSent] = useState<Invitation | null>(null);
  const [copied, setCopied] = useState(false);
  const invite = useMutation(invitePersonMutationOptions());

  const canSubmit = email.trim().length > 0;

  const close = () => {
    if (invite.isPending) return;
    invite.reset();
    setEmail("");
    setAdmin(false);
    setSent(null);
    setCopied(false);
    onOpenChange(false);
  };

  return (
    <Dialog
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {sent ? t("Invitation created") : t("Invite someone")}
          </DialogTitle>
          <DialogDescription>
            {sent
              ? t(
                  "Send this link to the person. It is valid for 7 days and can be used only once.",
                )
              : t("Create a one-time link for someone to join this OpenBot.")}
          </DialogDescription>
        </DialogHeader>
        {sent ? (
          <>
            <DialogBody>
              <Field>
                <FieldLabel htmlFor={`${formId}-link`}>
                  {t("Invitation link")}
                </FieldLabel>
                <div className="flex flex-col items-start gap-2">
                  <Textarea
                    aria-label={t("Invitation link")}
                    className="min-h-16 resize-none break-all font-mono text-xs"
                    id={`${formId}-link`}
                    onFocus={(event) => event.currentTarget.select()}
                    readOnly
                    rows={3}
                    value={sent.acceptUrl}
                  />
                  <Button
                    onClick={() => {
                      void navigator.clipboard
                        ?.writeText(sent.acceptUrl)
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
            <DialogFooter>
              <Button onClick={close} type="button">
                {t("Done")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="flex min-h-0 flex-1 flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canSubmit || invite.isPending) return;
              invite.mutate(
                { email: email.trim(), role: admin ? "admin" : "user" },
                {
                  onSuccess: (created) => {
                    setSent(created);
                    onInvited(created);
                  },
                },
              );
            }}
          >
            <DialogBody>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor={`${formId}-email`}>
                    {t("Email")}
                  </FieldLabel>
                  <Input
                    autoComplete="email"
                    id={`${formId}-email`}
                    onChange={(event) => {
                      setEmail(event.target.value);
                      invite.reset();
                    }}
                    required
                    type="email"
                    value={email}
                  />
                </Field>
                <RoleField
                  admin={admin}
                  disabled={invite.isPending}
                  onChange={(next) => {
                    setAdmin(next);
                    invite.reset();
                  }}
                />
              </FieldGroup>
              {invite.error ? (
                <p className="text-destructive text-sm" role="alert">
                  {(() => {
                    const key = inviteErrorKey(invite.error.message);
                    return key ? t(key) : invite.error.message;
                  })()}
                </p>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button onClick={close} type="button" variant="ghost">
                {t("Cancel")}
              </Button>
              <Button disabled={!canSubmit || invite.isPending} type="submit">
                {invite.isPending ? t("Sending…") : t("Send invite")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
