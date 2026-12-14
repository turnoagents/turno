import { type ReactNode, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/brand/brand-mark";
import { Button } from "@/components/ui/button";
import {
  type ClientRefusal,
  clientRefusal,
  subscribeClientRefusal,
} from "@/lib/client-version/refusal";
import { appConfig } from "@/lib/generated/application-config";

/**
 * The app, unless the server no longer serves this build; then one screen that says what to do,
 * in place of every route.
 *
 * At the root, around the whole app, so it shows before sign-in as well as after: a refused build
 * would fail every request behind the sign-in screen, and asking somebody to sign in to find that
 * out is the worse of the two orders. The refusal comes from `lib/client.ts`, which notes the
 * server's `CLIENT_UPDATE_REQUIRED` answer on any request; until one arrives, the app draws as it
 * always did.
 */
export function ClientVersionGate({ children }: { children: ReactNode }) {
  const refusal = useSyncExternalStore(
    subscribeClientRefusal,
    clientRefusal,
    () => null,
  );
  return refusal ? <UpdateScreen refusal={refusal} /> : children;
}

function UpdateScreen({ refusal }: { refusal: ClientRefusal }) {
  const { t } = useTranslation();
  const product = appConfig.brand.productName;
  const download = refusal.downloadUrl ?? "https://turnoagents.com";
  return (
    <main className="flex min-h-dvh w-full flex-col items-center justify-center bg-background p-4 text-foreground">
      <div className="-mt-12 flex w-full max-w-96 flex-col items-center text-center">
        <BrandMark size={56} />
        <h1 className="mt-8 text-balance text-2xl font-medium tracking-tight">
          {t("Update {{product}} to keep using it", { product })}
        </h1>
        <p className="mt-3 text-balance text-muted-foreground">
          {t(
            "This version of {{product}} is older than the server it talks to. Install the new version to continue.",
            { product },
          )}
        </p>
        <div className="mt-6 flex flex-col items-center gap-2">
          <Button
            size="xl"
            render={<a href={download} rel="noreferrer" target="_blank" />}
          >
            {t("Download {{product}}", { product })}
          </Button>
          <Button
            size="lg"
            variant="ghost"
            onClick={() => window.location.reload()}
            type="button"
          >
            {t("Reload")}
          </Button>
        </div>
        <p
          className="mt-6 text-xs text-muted-foreground"
          data-testid="client-version-detail"
        >
          {t(
            "This app: {{client}} {{version}} · Server serves {{minimum}} or newer",
            {
              client: refusal.client,
              version: refusal.version,
              minimum: refusal.minimumVersion,
            },
          )}
        </p>
      </div>
    </main>
  );
}
