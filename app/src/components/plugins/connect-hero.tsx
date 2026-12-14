import { IconLoader2 } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/brand/brand-mark";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { appGainText } from "@/lib/plugins/app-gain";
import { pluginsPageQueryOptions } from "@/lib/plugins/queries";
import { cn } from "@/lib/utils";
import { VendorMark } from "./vendor-mark";

/**
 * The app about to be connected, in the words and the artwork the rest of the app already uses.
 *
 * `id` is whatever names the app in the caller's own list: a server id, a broker slug or a
 * catalogue key. The mark is looked up from it, and the one-line summary — the thing a Bot gains by
 * being connected — comes from the catalogue first, then from the caller's own description.
 */
export type ConnectHeroApp = {
  id: string;
  name: string;
  logo?: string | null;
};

/**
 * The two marks, the dotted line between them and the sentence about what the connection brings.
 *
 * THE LINE PULSES ONLY WHILE A CONSENT IS OPEN. It is drawn as a row of dots rather than a dashed
 * border so the marks look linked rather than boxed together, and each dot's pulse is staggered to
 * read as one signal crossing the gap. `motion-safe` is the whole reduced-motion decision: a person
 * who asked for less movement gets the same line, still.
 *
 * The summary is the catalogue's own line — "Read your email." — and never a sentence assembled
 * from a vendor name, so an app with no summary says something true about every app instead of
 * something wrong about this one.
 */
export function ConnectHero({
  app,
  waiting,
  description,
}: {
  app: ConnectHeroApp;
  /** A consent is open in the other tab; false draws the same header without the pulse. */
  waiting: boolean;
  /** The app's own description, used when the catalogue has no summary for it. */
  description?: string | null;
}) {
  const { t } = useTranslation();
  const page = useQuery(pluginsPageQueryOptions());
  const summary = appGainText({
    id: app.id,
    name: app.name,
    description,
    servers: page.data?.servers,
    catalogue: page.data?.catalogue,
  });

  const gain = summary ?? t("Turno gets the tools this account can access.");
  return (
    <div
      className="flex flex-col items-center gap-5 text-center"
      data-connect-hero={app.id}
      data-connect-state={waiting ? "waiting" : "idle"}
    >
      <div className="flex items-center justify-center gap-3">
        <span
          className="flex size-14 shrink-0 items-center justify-center rounded-2xl border border-border bg-muted/40 shadow-xs"
          data-connect-product=""
        >
          <BrandMark size={32} />
        </span>
        <span aria-hidden="true" className="flex items-center gap-2">
          {[0, 1, 2, 3, 4].map((dot) => (
            <span
              key={dot}
              className={cn(
                "size-1.5 rounded-full bg-primary/70",
                waiting && "motion-safe:animate-pulse",
              )}
              data-connect-dot={waiting ? "waiting" : "idle"}
              style={waiting ? { animationDelay: `${dot * 160}ms` } : undefined}
            />
          ))}
        </span>
        <span
          className="flex size-14 shrink-0 items-center justify-center rounded-2xl border border-border bg-muted/40 shadow-xs"
          data-connect-app=""
        >
          <VendorMark
            className="size-8"
            id={app.id}
            logo={app.logo}
            name={app.name}
          />
        </span>
      </div>
      <div className="flex max-w-sm flex-col gap-1.5">
        <h2 className="font-heading font-medium text-lg text-foreground">
          {t("Connect {{name}}", { name: app.name })}
        </h2>
        <p className="text-balance text-muted-foreground text-sm">{gain}</p>
        <p className="text-balance text-muted-foreground text-xs">
          {t(
            "You sign in to {{title}} in your browser. Turno never sees your password.",
            { title: app.name },
          )}
        </p>
      </div>
    </div>
  );
}

/**
 * The dialog the person comes back to while the vendor's consent page is open in the other tab.
 *
 * THE SAME HEADER EVERYWHERE. A card in a conversation, a row on a Bot's page and a row in the app
 * directory all start a connection the same way (see `useConnectInNewTab`), so they all show the
 * same waiting state: the two marks, what the Bot gains, and one way to stop waiting. The dialog is
 * the reference's own shape for that state and is drawn over whichever screen started the flow.
 *
 * CANCEL ENDS THE WAIT, NOT THE OTHER TAB. This tab never had a handle it could close safely — an
 * ordinary redirect in another tab is not something this document can reach — so Cancel stops this
 * screen watching and leaves the vendor's tab where it is, exactly as closing the dialog does.
 */
export function ConnectWaitDialog({
  app,
  open,
  onCancel,
  description,
}: {
  app: ConnectHeroApp;
  open: boolean;
  onCancel: () => void;
  description?: string | null;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent
        aria-label={t("Connect {{name}}", { name: app.name })}
        className="max-w-md gap-6 p-6"
      >
        <ConnectHero app={app} description={description} waiting={open} />
        <DialogFooter className="justify-between">
          <Button onClick={onCancel} size="sm" variant="ghost">
            {t("Cancel")}
          </Button>
          <span
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-muted px-2.5 font-medium text-[0.8rem] text-foreground"
            role="status"
          >
            <IconLoader2
              aria-hidden="true"
              className="size-3.5 motion-safe:animate-spin"
            />
            {t("Waiting for the browser…")}
          </span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
