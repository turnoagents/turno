import { IconCheck, IconCopy, IconLoader2 } from "@tabler/icons-react";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AndroidInstallSteps,
  IosInstallSteps,
} from "@/components/layout/install-steps";
import { SystemMark } from "@/components/phone/system-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { PHONE_CONNECT_URL, type PhoneConnectState } from "@/lib/phone-connect";

/**
 * The phone pop-up (#503 v3): the 560 Modal of the design system, a fixed footer with the live
 * state, and the #466 install guide reused below the QR. On a phone the same content is a bottom
 * sheet, the same manner as the hint it comes from.
 */
export function PhoneConnectDialog({
  open,
  onOpenChange,
  phone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  phone: PhoneConnectState;
}) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const [platform, setPlatform] = useState<"ios" | "android">("ios");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || phone.status !== "connected") return;
    const timer = window.setTimeout(() => onOpenChange(false), 1_200);
    return () => window.clearTimeout(timer);
  }, [onOpenChange, open, phone.status]);

  const copy = () => {
    void navigator.clipboard?.writeText(PHONE_CONNECT_URL).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    });
  };

  const body = (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-5 [scrollbar-width:thin]"
      data-testid="phone-connect-body"
    >
      <div className="flex flex-col items-center gap-5 text-center sm:flex-row sm:items-start sm:text-left">
        <div className="flex shrink-0 flex-col items-center gap-2">
          {/* The code is black on white in both themes on purpose: a dark QR does not scan. */}
          <div className="rounded-xl border border-border bg-white p-3">
            <QRCodeSVG size={175} value={PHONE_CONNECT_URL} />
          </div>
          <code className="max-w-[13rem] break-all font-mono text-muted-foreground text-xs">
            {PHONE_CONNECT_URL}
          </code>
          <Button onClick={copy} size="sm" variant="outline">
            <IconCopy aria-hidden className="size-4" />
            {copied ? t("Copied") : t("Copy address")}
          </Button>
        </div>
        <div className="flex min-w-0 flex-col gap-1.5 pt-1">
          <p className="font-medium text-sm">{t("Open on your phone")}</p>
          <p className="text-muted-foreground text-sm">
            {t("Scan the QR or type app.turnoagents.com in the browser.")}
          </p>
          <p className="mt-3 font-medium text-sm">
            {t("Sign in with the same account")}
          </p>
          <p className="text-muted-foreground text-sm">
            {t("Use the same Turno email.")}
          </p>
        </div>
      </div>

      <div className="mt-5 flex flex-col gap-4">
        <SegmentedControl
          aria-label={t("Installation guide")}
          onValueChange={setPlatform}
          options={[
            { id: "ios", label: t("iPhone") },
            { id: "android", label: t("Android") },
          ]}
          value={platform}
        />
        {platform === "ios" ? <IosInstallSteps /> : <AndroidInstallSteps />}
        <p className="text-muted-foreground text-xs">
          {t("It opens full screen, like an app.")}
        </p>
      </div>
    </div>
  );

  const footer = (
    <div className="shrink-0 border-border border-t px-6 pt-3 pb-4">
      <PhoneStatus
        onApprove={phone.onApprove}
        onRefuse={phone.onRefuse}
        phone={phone}
      />
    </div>
  );

  if (mobile) {
    return (
      <Sheet onOpenChange={onOpenChange} open={open}>
        <SheetContent
          className="flex max-h-[92dvh] flex-col gap-0 p-0"
          data-testid="phone-connect-dialog"
          side="bottom"
        >
          <SheetHeader className="px-6 pt-5 pr-12 pb-2">
            <SheetTitle className="text-[17px]">
              {t("Connect your phone")}
            </SheetTitle>
          </SheetHeader>
          {body}
          <p className="shrink-0 px-6 pt-1 text-center text-[11px] text-muted-foreground">
            {t("Scroll to see the full guide")}
          </p>
          {footer}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="flex max-h-[85svh] w-[calc(100%-2rem)] max-w-[560px] flex-col gap-0 overflow-hidden p-0"
        data-testid="phone-connect-dialog"
      >
        <DialogHeader className="px-6 pt-5 pb-2">
          <DialogTitle className="text-[17px]">
            {t("Connect your phone")}
          </DialogTitle>
        </DialogHeader>
        {body}
        {footer}
      </DialogContent>
    </Dialog>
  );
}

function PhoneStatus({
  phone,
  onApprove,
  onRefuse,
}: {
  phone: PhoneConnectState;
  onApprove?: () => void;
  onRefuse?: () => void;
}) {
  const { t } = useTranslation();
  if (phone.status === "connected") {
    return (
      <div
        className="flex items-center gap-3 rounded-xl border border-success/30 bg-success/10 px-4 py-3"
        data-testid="phone-status-connected"
      >
        <IconCheck aria-hidden className="size-5 shrink-0 text-success" />
        <div className="min-w-0">
          <p className="font-medium text-sm">{t("Connected")}</p>
          <p className="text-muted-foreground text-xs">
            {t("This phone can open Turno now.")}
          </p>
        </div>
      </div>
    );
  }
  if (phone.status === "request") {
    return (
      <div
        className="flex flex-wrap items-center gap-3 rounded-xl border border-(--border-strong) bg-muted/50 px-4 py-3"
        data-testid="phone-status-request"
      >
        <SystemMark
          className="size-5 shrink-0"
          name={phone.deviceName ?? ""}
          system={phone.system}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium text-sm">
              {t("{{device}} wants to access", {
                device: phone.deviceName ?? t("A phone"),
              })}
            </p>
            {phone.keyChanged ? (
              <Badge tone="caution">{t("New key")}</Badge>
            ) : null}
          </div>
          <p
            className={
              phone.keyChanged
                ? "font-medium text-amber-700 text-xs dark:text-amber-400"
                : "text-muted-foreground text-xs"
            }
          >
            {phone.keyChanged
              ? t(
                  "This device had access before and came back with a different key. Approve only if it was you.",
                )
              : t(
                  "It signed in with your account. Allow it only if it was you.",
                )}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {phone.keyChanged && phone.onRevoke ? (
            <Button onClick={phone.onRevoke} size="sm" variant="destructive">
              {t("Revoke")}
            </Button>
          ) : null}
          <Button onClick={onRefuse} size="sm" variant="outline">
            {t("Refuse")}
          </Button>
          <Button onClick={onApprove} size="sm">
            {t("Allow")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div
      className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3"
      data-testid="phone-status-waiting"
    >
      <IconLoader2
        aria-hidden
        className="size-5 shrink-0 animate-spin text-muted-foreground"
      />
      <div className="min-w-0">
        <p className="font-medium text-sm">{t("Waiting for the phone")}</p>
        <p className="text-muted-foreground text-xs">
          {t(
            "Follow the steps above on your phone. This screen updates on its own.",
          )}
        </p>
      </div>
    </div>
  );
}
