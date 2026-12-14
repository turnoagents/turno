import { IconX } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { servedPageQueryOptions } from "@/lib/deployment/queries";
import { thisBuild } from "@/lib/deployment/served-build";
import { appConfig } from "@/lib/generated/application-config";
/** The served build this browser closed the bar on, kept so it stays closed until a newer one. */
export const NEW_VERSION_DISMISSED = "openbot:new-version-dismissed";

/**
 * A slim bar saying the OpenBot serves a newer page than this one, with Reload, until this person
 * closes it.
 *
 * A tab left open across a release, and OpenBot Desktop's window, keep running the page they loaded.
 * The OpenBot still serves it, but it misses every fix since and can draw newer answers badly. Found
 * on a morning brief drawn as raw JSON in a window open since before 1.2.15. Below the oldest page
 * the OpenBot serves, the update screen takes over instead (`ClientVersionGate`); this is the page
 * that still works.
 *
 * Never loads the page by itself, so a half-written message is never lost: the person chooses when.
 * Closing it lasts until the OpenBot serves another build, in this browser, through reloads.
 *
 * Inside OpenBot Desktop it shows only while Desktop offers no update of its own: that bar's Update
 * and restart loads the page again too, so one bar says it (`UpdateBanner`).
 *
 * The same bar as the Desktop update's and the self-host one, packed from the left for the same
 * reason: the chat library's dev inspector floats over the top-right corner on localhost.
 */
export function NewVersionBanner() {
  const { t } = useTranslation();
  const product = appConfig.brand.productName;
  const { data: served } = useQuery(servedPageQueryOptions());
  const [loaded] = useState(thisBuild);
  const [dismissed, setDismissed] = useState(readDismissed);
  const sentence = t("A new version of {{product}} is available.", { product });

  if (!served || !loaded || served === loaded || served === dismissed)
    return null;

  return (
    <aside
      aria-label={t("New version of {{product}}", { product })}
      className="flex shrink-0 flex-col border-b border-border bg-muted/60 px-4 py-1.5 text-sm"
      data-slot="new-version-banner"
    >
      <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 text-pretty text-foreground" title={sentence}>
          {sentence}
        </p>
        <span className="flex shrink-0 items-center gap-2">
          <Button
            // Foreground, not the link variant's primary, which is a mid grey on the dark bar.
            className="px-0 text-foreground underline"
            onClick={() => window.location.reload()}
            size="sm"
            variant="link"
          >
            {t("Reload")}
          </Button>
          <Button
            aria-label={t("Dismiss")}
            onClick={() => {
              writeDismissed(served);
              setDismissed(served);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <IconX />
          </Button>
        </span>
      </div>
    </aside>
  );
}

/** Without the browser's storage, closing it lasts for this page only. */
function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(NEW_VERSION_DISMISSED);
  } catch {
    return null;
  }
}

function writeDismissed(build: string) {
  try {
    window.localStorage.setItem(NEW_VERSION_DISMISSED, build);
  } catch {
    // Closed for this page only.
  }
}
