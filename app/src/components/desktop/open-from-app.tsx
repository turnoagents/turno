import { useTranslation } from "react-i18next";
import { buttonVariants } from "@/components/ui/button";
import { appConfig } from "@/lib/generated/application-config";
import { DESKTOP_LINK } from "./desktop-return";

/**
 * What a browser opened at the address of Turno on its own computer sees (#425).
 *
 * A single-user Turno only answers its app: the app holds the installation secret and opens the
 * window through a one-use code. A browser has neither, so it is told where Turno opens and given
 * the one link that brings its window forward. The same sentence is the server's refusal, word for
 * word, so the gate and this page cannot drift.
 */
export function OpenFromApp() {
  const { t } = useTranslation();
  const product = appConfig.brand.productName;
  return (
    <main className="grid min-h-svh place-items-center bg-background p-6 text-foreground">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-xl font-semibold">
          {t("Open {{product}} from its app", { product })}
        </h1>
        <p className="text-balance text-sm text-muted-foreground">
          {t(
            "This Turno only opens from its own app. Open or update the Turno app.",
          )}
        </p>
        {/* An anchor rather than Button: Base UI gives a rendered anchor role="button", and this is a link. */}
        <a className={buttonVariants()} href={DESKTOP_LINK}>
          {t("Open {{product}}", { product })}
        </a>
      </div>
    </main>
  );
}
