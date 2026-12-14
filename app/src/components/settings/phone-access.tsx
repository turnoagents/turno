/**
 * "Access from a phone": the one place where a person decides whether their phone may reach this
 * computer, and which phones may.
 *
 * Laid out as Iris drew it (27/11): the switch, the request that is waiting for an answer, and the
 * list of phones that already have one. Nothing on this page is a pairing code — the CEO removed
 * those: a phone signs in with the account, and the computer approves it here, once.
 *
 * Every action is a real one, and every state has a sentence: a request that expires says when, a
 * phone that is paused says so, and a build with no supervisor says it cannot be asked instead of
 * pretending the feature is off.
 */
import {
  IconAlertTriangle,
  IconDevices,
  IconLock,
  IconShieldLock,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SystemMark } from "@/components/phone/system-mark";
import { TwoFactorSetup } from "@/components/settings/two-factor-setup";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { useIsMobile } from "@/hooks/use-mobile";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  needsFirewallNotice,
  type PhoneDevice,
  type PhoneRequest,
  phonesQueryOptions,
  remaining,
  remoteEnabledQueryOptions,
  supervisorQueryOptions,
  usePhoneAccessMutations,
  useRemoteMutations,
} from "@/lib/phone-access";
import { relativeTime } from "@/lib/relative-time";
import { twoFactorStatusQueryOptions } from "@/lib/two-factor";

/** The tone of each state, so a colour never has to be chosen at the call site. */
const ROUTE_TONE = {
  direct: "positive",
  relay: "neutral",
  paused: "caution",
} as const;

export function PhoneAccessPanel() {
  const { t } = useTranslation();
  /*
   * THE PHONE ROUTES ARE OPTIONAL. The server mounts them with its remote surface, and the account's
   * second factor with its own service. Asking anyway left a 404 in the console on every load of
   * this tab in an edition without them; the capability says before the request.
   */
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const phonesAvailable = capabilities?.phones === true;
  const twoFactorAvailable = capabilities?.twoFactor === true;
  const phones = useQuery({
    ...phonesQueryOptions(),
    enabled: phonesAvailable,
  });
  const supervisor = useQuery(supervisorQueryOptions());
  const published = useQuery({
    ...remoteEnabledQueryOptions(),
    enabled: phonesAvailable,
  });
  const actions = usePhoneAccessMutations();
  const power = useRemoteMutations();
  const factor = useQuery({
    ...twoFactorStatusQueryOptions(),
    enabled: twoFactorAvailable,
  });
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupLocked, setSetupLocked] = useState(false);
  const mobile = useIsMobile();

  const state = supervisor.data ?? "unavailable";
  const unavailable = state === "unavailable";
  // Two facts, and the switch reads both: the computer may be published to the account and its
  // supervisor may still be starting, which the person sees as "on".
  const on =
    state === "direct" ||
    state === "relay" ||
    state === "connecting" ||
    published.data === true;
  const pending = phones.data?.pending ?? null;
  const devices = phones.data?.devices ?? [];

  return (
    <div className="mx-auto flex w-full max-w-[768px] flex-col gap-6 px-4 pb-10 pt-6 sm:px-0 sm:pt-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-[28px] leading-9 font-semibold tracking-[-0.01em] text-foreground">
          {t("Access from a phone")}
        </h1>
        <p className="text-[14px] leading-5 text-muted-foreground">
          {t(
            "Use Turno on your phone, away from home. Each device needs your permission.",
          )}
        </p>
      </header>

      {/* The switch: the computer's own supervisor, not the account. */}
      <section className="flex items-center justify-between gap-6 rounded-xl border border-border bg-card px-5 py-4">
        <div className="flex flex-col gap-1">
          <span className="text-[14px] font-medium leading-5 text-foreground">
            {t("Remote access")}
          </span>
          <span className="text-[13px] leading-5 text-muted-foreground">
            {unavailable
              ? t("This build cannot be asked yet.")
              : on
                ? t("The devices authorized below can get in.")
                : t("Nobody gets in from a phone while this is off.")}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-[13px] text-muted-foreground">
            {unavailable ? t("Unavailable") : on ? t("On") : t("Off")}
          </span>
          <Switch
            aria-label={t("Remote access")}
            checked={on}
            disabled={
              unavailable || power.enable.isPending || power.disable.isPending
            }
            onCheckedChange={(next) =>
              next ? power.enable.mutate() : power.disable.mutate()
            }
          />
        </div>
      </section>

      {/* The account's own protection (#476). Optional since 28/11: the phone's second factor is
          the approval above, and this protects the account itself. */}
      {twoFactorAvailable && !unavailable && !factor.isError ? (
        <section className="flex items-center justify-between gap-4 rounded-xl border border-border bg-muted/40 px-5 py-4">
          <div className="flex items-start gap-3">
            <IconShieldLock
              aria-hidden
              className="mt-0.5 size-4 text-muted-foreground"
            />
            <div className="flex flex-col">
              <span className="text-[13px] font-medium text-foreground">
                {factor.data?.enabled
                  ? t("Two-step verification is on")
                  : t("Turn on two-step verification")}
              </span>
              <span className="text-[13px] leading-5 text-muted-foreground">
                {factor.data?.enabled
                  ? t(
                      "The account asks for the authenticator code when it needs to confirm it’s you.",
                    )
                  : t(
                      "Optional. It protects your account even when a phone is approved.",
                    )}
              </span>
            </div>
          </div>
          <Button
            onClick={() => {
              setSetupLocked(false);
              setSetupOpen(true);
            }}
            size="sm"
            variant="secondary"
          >
            {factor.data?.enabled
              ? t("Manage")
              : t("Turn on two-step verification")}
          </Button>
        </section>
      ) : null}

      {/* Windows asks once, and the answer is not in this app. */}
      {needsFirewallNotice() && on ? (
        <section className="flex items-start justify-between gap-4 rounded-xl border border-border bg-muted/40 px-5 py-4">
          <div className="flex items-start gap-3">
            <IconAlertTriangle
              aria-hidden
              className="mt-0.5 size-4 text-muted-foreground"
            />
            <div className="flex flex-col">
              <span className="text-[13px] font-medium text-foreground">
                {t("Windows: let Turno through the firewall")}
              </span>
              <span className="text-[13px] leading-5 text-muted-foreground">
                {t(
                  "On the first connection Windows may ask about the firewall. Choose “Allow access” on private networks. Without it, the phone cannot connect directly.",
                )}
              </span>
            </div>
          </div>
          <Button size="sm" variant="secondary" disabled>
            {t("Got it")}
          </Button>
        </section>
      ) : null}

      {/* The request waiting for an answer. */}
      {pending ? (
        <PendingCard
          request={pending}
          onAllow={() => actions.approve.mutate(pending.id)}
          onRefuse={() => actions.refuse.mutate(pending.id)}
          onRevoke={() => actions.revoke.mutate(pending.id)}
          busy={
            actions.approve.isPending ||
            actions.refuse.isPending ||
            actions.revoke.isPending
          }
        />
      ) : null}

      {/* Who already has permission. */}
      <section className="flex flex-col rounded-xl border border-border bg-card">
        <header className="flex items-center gap-2 px-5 pt-4 pb-3">
          <h2 className="text-[14px] font-semibold text-foreground">
            {t("Authorized devices")}
          </h2>
          {devices.length > 0 ? (
            <Badge tone="neutral" count>
              {devices.length}
            </Badge>
          ) : null}
        </header>

        {phones.isError ? (
          <p className="px-5 pb-6 pt-4 text-[13px] leading-5 text-destructive">
            {t(
              "Could not read the phones from the computer. Try again in a moment.",
            )}
          </p>
        ) : devices.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-5 pb-8 pt-6 text-center">
            <span className="grid size-12 place-items-center rounded-full bg-muted">
              <IconDevices
                aria-hidden
                className="size-5 text-muted-foreground"
              />
            </span>
            <span className="text-[14px] font-medium text-foreground">
              {t("No phone connected")}
            </span>
            <p className="max-w-[380px] text-[13px] leading-5 text-muted-foreground">
              {t(
                "Install Turno on your phone and sign in with your account. The request appears here.",
              )}
            </p>
          </div>
        ) : (
          <ul className="flex flex-col px-2 pb-2">
            {devices.map((device) => (
              <DeviceRow
                key={device.id}
                device={device}
                busy={
                  actions.pause.isPending ||
                  actions.resume.isPending ||
                  actions.revoke.isPending
                }
                onPause={() => actions.pause.mutate(device.id)}
                onResume={() => actions.resume.mutate(device.id)}
                onRevoke={() => actions.revoke.mutate(device.id)}
              />
            ))}
          </ul>
        )}

        <p className="border-t border-border px-5 py-3 text-[12px] leading-4 text-muted-foreground">
          {t(
            "This computer or an already authorised device approves each new phone.",
          )}
        </p>
      </section>

      {mobile ? (
        <Sheet
          onOpenChange={(open) => {
            if (!open && setupLocked) return;
            setSetupOpen(open);
          }}
          open={setupOpen}
        >
          <SheetContent
            className="flex max-h-[92dvh] flex-col gap-0 p-0"
            side="bottom"
          >
            <SheetHeader className="px-6 pt-5 pr-12 pb-2">
              <SheetTitle className="text-[17px]">
                {t("Two-step verification")}
              </SheetTitle>
            </SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5">
              <TwoFactorSetup
                onDone={() => {
                  setSetupOpen(false);
                  void factor.refetch();
                }}
                onLockedChange={setSetupLocked}
              />
            </div>
            <div className="shrink-0 border-t border-border px-6 pt-3 pb-4">
              <Button
                className="h-11 w-full"
                disabled={setupLocked}
                onClick={() => setSetupOpen(false)}
                variant="secondary"
              >
                {t("Cancel")}
              </Button>
            </div>
          </SheetContent>
        </Sheet>
      ) : (
        <Dialog
          onOpenChange={(open) => {
            if (!open && setupLocked) return;
            setSetupOpen(open);
          }}
          open={setupOpen}
        >
          <DialogContent
            className="max-w-[560px]"
            showCloseButton={!setupLocked}
          >
            <DialogHeader>
              <DialogTitle>{t("Two-step verification")}</DialogTitle>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <TwoFactorSetup
                onDone={() => {
                  setSetupOpen(false);
                  void factor.refetch();
                }}
                onLockedChange={setSetupLocked}
              />
            </div>
            <DialogFooter>
              <Button
                disabled={setupLocked}
                onClick={() => setSetupOpen(false)}
                variant="secondary"
              >
                {t("Cancel")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function PendingCard({
  request,
  onAllow,
  onRefuse,
  onRevoke,
  busy,
}: {
  request: PhoneRequest;
  onAllow: () => void;
  onRefuse: () => void;
  /** Ends this device's access altogether, not only this request for a new key. */
  onRevoke: () => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted">
            <SystemMark name={request.name} system={request.system} />
          </span>
          <div className="flex flex-col gap-0.5">
            <span className="text-[14px] font-medium leading-5 text-foreground">
              {t("{{name}} wants to access your Turno", { name: request.name })}
            </span>
            <span className="text-[13px] leading-5 text-muted-foreground">
              {t("Signed in just now with your account")}
            </span>
          </div>
        </div>
        <Badge tone={request.keyChanged ? "caution" : "neutral"}>
          {request.keyChanged ? t("New key") : t("New")}
        </Badge>
      </div>

      <dl className="grid grid-cols-[88px_1fr] gap-x-4 gap-y-2 rounded-lg bg-muted/40 px-4 py-3 text-[13px]">
        <dt className="text-muted-foreground">{t("System")}</dt>
        <dd className="text-foreground">{request.system}</dd>
        {request.city ? (
          <>
            <dt className="text-muted-foreground">{t("Location")}</dt>
            <dd className="text-foreground">{request.city}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">{t("Requested")}</dt>
        <dd className="text-foreground">
          {remaining(request.expiresAt) === 0
            ? t("Now — expires in less than 1 min")
            : t("Now — expires in {{minutes}} min", {
                minutes: remaining(request.expiresAt),
              })}
        </dd>
      </dl>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <span
          className={
            request.keyChanged
              ? "text-[12px] leading-4 font-medium text-amber-700 dark:text-amber-400"
              : "text-[12px] leading-4 text-muted-foreground"
          }
        >
          {request.keyChanged
            ? t(
                "This device had access before and came back with a different key. Approve only if it was you.",
              )
            : t(
                "Only if it is you. Afterwards this phone enters without asking again.",
              )}
        </span>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {request.keyChanged ? (
            <Button
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={onRevoke}
            >
              {t("Revoke")}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" disabled={busy} onClick={onRefuse}>
            {t("Refuse")}
          </Button>
          <Button size="sm" disabled={busy} onClick={onAllow}>
            {t("Allow")}
          </Button>
        </div>
      </div>
    </section>
  );
}

/**
 * The phone's own system, as its mark: Apple for an iPhone or an iPad, Android for an Android.
 *
 * A generic handset says nothing; the mark is what lets a person find "the iPhone" in a list of
 * three at a glance. Tabler's brand glyphs are the stand-in here — the official artwork is not in
 * the tree, and copying it in would be a licence question for the Atlas, not for this screen.
 */
function DeviceRow({
  device,
  busy,
  onPause,
  onResume,
  onRevoke,
}: {
  device: PhoneDevice;
  busy: boolean;
  onPause: () => void;
  onResume: () => void;
  onRevoke: () => void;
}) {
  const { t } = useTranslation();
  const paused = device.state === "paused" || device.route === "paused";
  const system = device.system.trim() || t("Unknown");
  return (
    <li>
      <Item className="px-3 py-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted">
          <SystemMark name={device.name} system={device.system} />
        </span>
        <ItemContent>
          <ItemTitle>{device.name}</ItemTitle>
          <ItemDescription>
            {paused
              ? system
              : t("Last seen {{when}} · {{system}}", {
                  when: relativeTime(device.lastSeenAt),
                  system,
                })}
          </ItemDescription>
        </ItemContent>
        <div className="flex shrink-0 items-center gap-2">
          <Badge tone={ROUTE_TONE[device.route]}>
            {device.route === "direct"
              ? t("Direct")
              : device.route === "relay"
                ? t("Via relay")
                : t("Paused")}
          </Badge>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={paused ? onResume : onPause}
          >
            {paused ? t("Resume") : t("Pause")}
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={onRevoke}
          >
            {t("Revoke")}
          </Button>
        </div>
      </Item>
    </li>
  );
}

/** The lock the page shows when the account is signed out of this feature altogether. */
export function PhoneAccessLocked({ reason }: { reason: string }) {
  const { t } = useTranslation();
  return (
    <div className="mx-auto flex w-full max-w-[768px] flex-col items-center gap-3 rounded-xl border border-border bg-card px-6 py-12 text-center">
      <span className="grid size-12 place-items-center rounded-full bg-muted">
        <IconLock aria-hidden className="size-5 text-muted-foreground" />
      </span>
      <span className="text-[14px] font-medium text-foreground">
        {t("Remote access is not available")}
      </span>
      <p className="max-w-[420px] text-[13px] leading-5 text-muted-foreground">
        {reason}
      </p>
    </div>
  );
}
