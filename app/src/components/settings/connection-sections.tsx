import {
  IconDeviceLaptop,
  IconLogout,
  IconPlugConnected,
} from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { RowMark } from "@/components/layout/row-mark";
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
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  changeConnectionMutationOptions,
  signOutOfConnectedTurnoMutationOptions,
} from "@/lib/desktop/mutations";
import { appConfig } from "@/lib/generated/application-config";

/** The address's host, which is how a person names the server they connect to. */
export function hostOf(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return address;
  }
}

/**
 * Settings → Computer inside a Turno Desktop that is connected to a Turno running somewhere else:
 * where it is connected and the two ways out, then the app's own details (`details`: its version,
 * updates and log folder, which are about the app and stay).
 *
 * Nothing of Turno runs on this computer then, so there are no services to restart or stop, no
 * memory to report and no install folder. Both ways out end with the window back at setup, so this
 * page goes with them, as it does on Stop.
 */
export function ConnectionSections({
  address,
  details,
}: {
  address: string;
  details: ReactNode;
}) {
  const { t } = useTranslation();
  const host = hostOf(address);
  return (
    <>
      <PageSection
        title={t("Where {{product}} runs", {
          product: appConfig.brand.productName,
        })}
      >
        <PageRows>
          <Item size="sm">
            <RowMark>
              <IconPlugConnected className="size-4" />
            </RowMark>
            <ItemContent>
              <ItemTitle>{t("Connected to")}</ItemTitle>
              <ItemDescription className="line-clamp-none break-all">
                {address}
              </ItemDescription>
            </ItemContent>
          </Item>
          <Separator />
          <SignOutRow host={host} />
          <Separator />
          <UseThisComputerRow host={host} />
        </PageRows>
      </PageSection>
      {details}
    </>
  );
}

/** The dialog every way out asks first: a title, what happens, what is kept, and a confirm. */
function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  error,
  confirm,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** The sentence said when the desktop app could not do it; nothing until it did not. */
  error: string | null;
  confirm: string;
  pending: boolean;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {error ? (
          <DialogBody className="mt-4 text-sm">
            <p className="text-destructive" role="alert">
              {error}
            </p>
          </DialogBody>
        ) : null}
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            {t("Cancel")}
          </Button>
          <Button disabled={pending} onClick={onConfirm} size="sm">
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SignOutRow({ host }: { host: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const signOut = useMutation(signOutOfConnectedTurnoMutationOptions());
  // On success the desktop app is showing setup, and this page goes with it.
  const leaving = signOut.isPending || signOut.isSuccess;
  return (
    <>
      <Item size="sm">
        <RowMark>
          <IconLogout className="size-4" />
        </RowMark>
        <ItemContent>
          <ItemTitle>{t("Sign out")}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            {t("Sign out of this server on this computer.")}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button onClick={() => setOpen(true)} size="sm" variant="outline">
            {t("Sign out")}
          </Button>
        </ItemActions>
      </Item>
      <ConfirmDialog
        confirm={leaving ? t("Signing out…") : t("Sign out")}
        description={t(
          "You'll sign in again in your browser the next time you use {{product}} here. Your agents and conversations stay as they are.",
          { product: appConfig.brand.productName },
        )}
        error={signOut.error ? t("Couldn't sign out. Try again.") : null}
        onConfirm={() => signOut.mutate()}
        onOpenChange={setOpen}
        open={open}
        pending={leaving}
        title={t("Sign out of {{host}}?", { host })}
      />
    </>
  );
}

/**
 * Settings → Computer inside a Turno Desktop that runs Turno on this computer: where it runs, and
 * the way to connect to a Turno server instead. Drawn above `ThisComputerSections`, and only by a
 * desktop app that can connect.
 *
 * It stops Turno here, as Stop does, and the window shows setup at the choice of where Turno runs.
 * This page goes with it.
 */
export function ConnectInsteadSection() {
  const { t } = useTranslation();
  const product = appConfig.brand.productName;
  const [open, setOpen] = useState(false);
  const change = useMutation(changeConnectionMutationOptions());
  const leaving = change.isPending || change.isSuccess;
  return (
    <PageSection title={t("Where {{product}} runs", { product })}>
      <PageRows>
        <Item size="sm">
          <RowMark>
            <IconDeviceLaptop className="size-4" />
          </RowMark>
          <ItemContent>
            <ItemTitle>{t("On this computer")}</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {t(
                "{{product}} runs on this computer. You can connect to a {{product}} server instead.",
                { product },
              )}
            </ItemDescription>
          </ItemContent>
          <ItemActions className="w-full @min-[40rem]:w-auto">
            <Button onClick={() => setOpen(true)} size="sm" variant="outline">
              {t("Connect to a server")}
            </Button>
          </ItemActions>
        </Item>
      </PageRows>
      <ConfirmDialog
        confirm={leaving ? t("Stopping…") : t("Stop and open setup")}
        description={t(
          "{{product}} stops on this computer and setup opens, where you type the server's address. Nothing on this computer is lost, and you can come back to it later.",
          { product },
        )}
        error={change.error ? t("Couldn't open setup. Try again.") : null}
        onConfirm={() => change.mutate()}
        onOpenChange={setOpen}
        open={open}
        pending={leaving}
        title={t("Connect to a server instead?")}
      />
    </PageSection>
  );
}

function UseThisComputerRow({ host }: { host: string }) {
  const { t } = useTranslation();
  const product = appConfig.brand.productName;
  const [open, setOpen] = useState(false);
  const change = useMutation(changeConnectionMutationOptions());
  // On success the desktop app is showing setup, and this page goes with it.
  const leaving = change.isPending || change.isSuccess;
  return (
    <>
      <Item size="sm">
        <RowMark>
          <IconDeviceLaptop className="size-4" />
        </RowMark>
        <ItemContent>
          <ItemTitle>{t("Use this computer instead")}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            {t("Run every part of {{product}} on this computer.", { product })}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button onClick={() => setOpen(true)} size="sm" variant="outline">
            {t("Use this computer")}
          </Button>
        </ItemActions>
      </Item>
      <ConfirmDialog
        confirm={leaving ? t("Opening setup…") : t("Switch to this computer")}
        description={t(
          "This signs you out of {{host}} and opens setup, where you choose where {{product}} runs. Nothing on this computer is lost, and you can connect to {{host}} again later.",
          { host, product },
        )}
        error={change.error ? t("Couldn't open setup. Try again.") : null}
        onConfirm={() => change.mutate()}
        onOpenChange={setOpen}
        open={open}
        pending={leaving}
        title={t("Use {{product}} on this computer instead?", { product })}
      />
    </>
  );
}
