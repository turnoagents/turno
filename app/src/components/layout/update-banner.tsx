import { IconX } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import i18n from "i18next";
import { useTranslation } from "react-i18next";
import { NewVersionBanner } from "@/components/layout/new-version-banner";
import { Button } from "@/components/ui/button";
import {
  dismissAppUpdateMutationOptions,
  installAppUpdateMutationOptions,
} from "@/lib/desktop/mutations";
import {
  type DesktopAppUpdate,
  desktopAppUpdateQueryOptions,
} from "@/lib/desktop/queries";
import { appConfig } from "@/lib/generated/application-config";
import { queryClient } from "@/query-client";

/**
 * A slim bar saying a newer OpenBot Desktop is out, with Update and restart, until this person
 * closes it.
 *
 * Only inside OpenBot Desktop. The desktop app reads its update feed and this asks the app, so a
 * browser on a self-hosted OpenBot never asks for it. Closing it lasts until a newer version comes
 * out, through reloads and restarts, because the app keeps it.
 *
 * Without a Desktop update to offer, in a browser too, it is the page's own new-version bar
 * (`NewVersionBanner`), so one bar at a time says what to update.
 *
 * The same bar as the self-host one, so it reads as OpenBot's own, and packed from the left for the
 * same reason: the chat library's dev inspector floats over the top-right corner on localhost.
 */
export function UpdateBanner() {
  const { t } = useTranslation();
  const offer = useQuery(desktopAppUpdateQueryOptions());
  const dismiss = useMutation(dismissAppUpdateMutationOptions(queryClient));
  const install = useMutation(installAppUpdateMutationOptions(queryClient));

  const version = offer.data?.version;
  // No Desktop update to offer: the page's own, when the OpenBot serves a newer one. Never both,
  // since Update and restart loads the page again too.
  if (!version) return offer.isLoading ? null : <NewVersionBanner />;
  const progress = offer.data?.installing ?? null;
  const busy = install.isPending || progress !== null;

  return (
    <aside
      aria-label={t("{{product}} update", {
        product: appConfig.brand.productName,
      })}
      className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-border bg-muted/60 px-4 py-1.5 text-sm"
    >
      <p className="text-foreground">
        {t("{{product}} {{version}} is available.", {
          product: appConfig.brand.productName,
          version,
        })}
      </p>
      {busy ? (
        progress?.waitingConversations ? (
          <span className="flex items-center gap-2">
            <p className="text-muted-foreground" role="status">
              {describe(progress)}
            </p>
            <Button
              className="px-0 text-foreground underline"
              onClick={() => install.mutate(true)}
              size="sm"
              variant="link"
            >
              {t("Update now")}
            </Button>
          </span>
        ) : (
          <p className="text-muted-foreground" role="status">
            {describe(progress)}
          </p>
        )
      ) : (
        <span className="flex items-center gap-2">
          <Button
            // Foreground, not the link variant's primary, which is a mid grey on the dark bar.
            className="px-0 text-foreground underline"
            onClick={() => install.mutate()}
            size="sm"
            variant="link"
          >
            {t("Update and restart")}
          </Button>
          <Button
            aria-label={t("Dismiss")}
            disabled={dismiss.isPending}
            onClick={() => dismiss.mutate(version)}
            size="icon-xs"
            variant="ghost"
          >
            <IconX />
          </Button>
        </span>
      )}
      {install.error && !busy ? (
        <p className="basis-full text-destructive" role="alert">
          {t("Couldn't install the update: {{reason}}", {
            reason: reason(install.error),
          })}
        </p>
      ) : null}
    </aside>
  );
}

/** "Downloading… 25%", "Waiting for N conversations to finish", then "Restarting…". */
export function describe(progress: DesktopAppUpdate["installing"]): string {
  if (progress?.restarting) return i18n.t("Restarting…");
  if (progress?.waitingConversations)
    return progress.waitingConversations === 1
      ? i18n.t("Waiting for 1 conversation to finish")
      : i18n.t("Waiting for {{count}} conversations to finish", {
          count: progress.waitingConversations,
        });
  if (!progress?.total) return i18n.t("Downloading…");
  return i18n.t("Downloading… {{percent}}%", {
    percent: Math.min(
      100,
      Math.round((progress.downloaded / progress.total) * 100),
    ),
  });
}

/** The desktop app refuses with its own sentence, as a plain string. */
function reason(error: unknown): string {
  const said = error instanceof Error ? error.message : String(error);
  // The updater reports a failed signature in English. The page speaks the person's language, and
  // this is the one refusal a person can act on: the archive was changed or truncated in transit.
  if (/signature verification failed/i.test(said)) {
    return i18n.t("The update signature doesn't match.");
  }
  return said;
}
