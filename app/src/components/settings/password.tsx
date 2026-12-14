import { IconChevronRight, IconLock } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { changePassword } from "@/lib/auth/client";
import { authProvidersQueryOptions } from "@/lib/auth/queries";

/**
 * The form that changes the password this account signs in with.
 *
 * Better Auth's own `/change-password` route, through `changePassword`; the current password is
 * verified there, so a wrong one is a refusal rather than a field the screen can check. The form
 * only checks what the screen can know: both new fields are the same and long enough for the
 * server's minimum.
 *
 * `submitChange` is injectable so the states can be exercised without the Better Auth client, which
 * is a proxy and cannot have a method replaced.
 */
export function PasswordForm({
  submitChange = changePassword,
  onChanged,
}: {
  submitChange?: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<void>;
  /** Called after a successful change, so the row can close the dialog and say so. */
  onChanged?: () => void;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready =
    current.length > 0 && next.length >= 8 && confirm.length > 0 && !sending;

  const edit = (setter: (value: string) => void) => (value: string) => {
    setter(value);
    setError(null);
  };

  return (
    <form
      className="flex w-full flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        if (next !== confirm) {
          setError(t("The new passwords do not match."));
          return;
        }
        setSending(true);
        setError(null);
        void submitChange(current, next)
          .then(() => {
            setCurrent("");
            setNext("");
            setConfirm("");
            onChanged?.();
          })
          .catch((caught: unknown) => {
            setError(
              caught instanceof Error
                ? t(caught.message)
                : t("Couldn't change your password. Try again."),
            );
          })
          .finally(() => setSending(false));
      }}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${formId}-current`}>
            {t("Current password")}
          </FieldLabel>
          <Input
            autoComplete="current-password"
            disabled={sending}
            id={`${formId}-current`}
            onChange={(event) => edit(setCurrent)(event.target.value)}
            required
            type="password"
            value={current}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${formId}-new`}>{t("New password")}</FieldLabel>
          <Input
            autoComplete="new-password"
            disabled={sending}
            id={`${formId}-new`}
            minLength={8}
            onChange={(event) => edit(setNext)(event.target.value)}
            required
            type="password"
            value={next}
          />
          <FieldDescription>{t("Use at least 8 characters.")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${formId}-confirm`}>
            {t("Confirm new password")}
          </FieldLabel>
          <Input
            autoComplete="new-password"
            disabled={sending}
            id={`${formId}-confirm`}
            minLength={8}
            onChange={(event) => edit(setConfirm)(event.target.value)}
            required
            type="password"
            value={confirm}
          />
        </Field>
      </FieldGroup>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <Button className="self-end" disabled={!ready} type="submit">
        {sending ? t("Changing…") : t("Change password")}
      </Button>
    </form>
  );
}

/**
 * The password as a row on General, in the same shape as the name: a summary that opens a dialog.
 *
 * Only on a deployment that signs people in with a password. An SSO account has no credential
 * account to change, so offering the row would be offering a button that can only refuse.
 */
export function PasswordRow({
  submitChange,
}: {
  /** Injectable for tests; the screen uses the Better Auth client. */
  submitChange?: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<void>;
} = {}) {
  const { t } = useTranslation();
  const providers = useQuery(authProvidersQueryOptions());
  const [open, setOpen] = useState(false);
  const [changed, setChanged] = useState(false);
  if (providers.data?.passwordAuth !== true) return null;
  return (
    <>
      <Separator />
      <Item
        render={
          <button
            onClick={() => {
              setChanged(false);
              setOpen(true);
            }}
            type="button"
          />
        }
        size="sm"
      >
        <ItemMedia variant="icon">
          <IconLock />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{t("Password")}</ItemTitle>
          <ItemDescription role={changed ? "status" : undefined}>
            {changed
              ? t("Your password has been changed.")
              : t("Change the password you use to sign in.")}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Change password")}</DialogTitle>
            <DialogDescription>
              {t("Use your current password to choose a new one.")}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            <PasswordForm
              onChanged={() => {
                setChanged(true);
                setOpen(false);
              }}
              submitChange={submitChange}
            />
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}
