import { IconChevronRight, IconX } from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { deviceHere } from "@/lib/device";
import { IosInstallSteps } from "./install-steps";

export const INSTALL_HINT_KEY = "turno.installHint.dismissed";

function remember() {
  try {
    window.localStorage.setItem(INSTALL_HINT_KEY, "1");
  } catch {
    // Private mode: it stays closed for this visit only.
  }
}

function dismissed(): boolean {
  try {
    return window.localStorage.getItem(INSTALL_HINT_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * A slim bar, once, in Safari on an iPhone where Turno is not installed (#461). A web page cannot
 * hide Safari's own bars; the app added to the Home Screen opens full screen, so this says how.
 * Closing it is kept in this browser and it does not come back. Nothing is drawn on any other
 * device, in the installed app, or on the desktop.
 *
 * The same bar as the update banner, so it reads as the app's own. The steps are the shared
 * `IosInstallSteps` (#503), the same ones the phone pop-up draws.
 */
export function InstallHint() {
  const { t } = useTranslation();
  const [closed, setClosed] = useState(dismissed);
  const [open, setOpen] = useState(false);
  const device = deviceHere();
  if (closed || device.family !== "ios" || device.install === "installed") {
    return null;
  }
  const close = () => {
    setClosed(true);
    remember();
  };
  return (
    <>
      <aside
        aria-label={t("Full screen")}
        className="flex shrink-0 items-center gap-x-1 border-b border-border bg-muted/60 py-0.5 pr-2 pl-1 text-sm"
        data-testid="install-hint"
      >
        <button
          aria-haspopup="dialog"
          className="flex min-h-9 min-w-0 flex-1 items-center gap-1 rounded-md py-1 pr-1 pl-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          data-testid="install-hint-open"
          onClick={() => setOpen(true)}
          type="button"
        >
          <span className="block min-w-0 flex-1 truncate text-foreground">
            {t("Full screen:")}{" "}
            <strong className="whitespace-nowrap">
              {t("add to Home Screen")}
            </strong>
          </span>
          <IconChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
        </button>
        <Button
          aria-label={t("Dismiss")}
          onClick={close}
          size="icon"
          variant="ghost"
        >
          <IconX />
        </Button>
      </aside>
      <Sheet onOpenChange={setOpen} open={open}>
        <SheetContent
          className="max-h-[92dvh] pb-[env(safe-area-inset-bottom)]"
          data-testid="install-steps"
          side="bottom"
        >
          <SheetHeader className="pr-12">
            <SheetTitle className="text-balance">
              {t("Open in full screen")}
            </SheetTitle>
            <SheetDescription className="text-pretty">
              {t("Add Turno to your Home Screen, from Safari.")}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 overflow-y-auto px-4 pb-1">
            <IosInstallSteps />
          </div>
          <SheetFooter>
            <p className="text-pretty text-center text-muted-foreground">
              {t("It opens full screen, like an app.")}
            </p>
            <Button
              onClick={() => {
                setOpen(false);
                close();
              }}
              size="lg"
            >
              {t("Got it")}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}
