import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { UpdateBanner } from "@/components/layout/update-banner";
import i18n, { ensureLocaleLoaded } from "@/i18n";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";

/**
 * The bars over the top of the app's content column, as the frame mounts them (`UpdateBanner`), for
 * new-version-banner.test.tsx to bundle and load in a real browser. The test's server serves this
 * script as each build's entry, under the build's own path, and names a build in its `/`.
 *
 * `?lang=pt-BR` draws it in Portuguese, with the catalog the app loads before it mounts; anything
 * else draws English.
 *
 * `window.__servedPageAsked()` is how many times the bar's question about the served page has been
 * answered, so the test knows a check landed before it looks.
 */
const lang =
  new URLSearchParams(window.location.search).get("lang") === "pt-BR"
    ? "pt-BR"
    : "en";
if (lang === "pt-BR") await ensureLocaleLoaded("pt-BR");
await i18n.changeLanguage(lang);

(window as unknown as { __servedPageAsked: () => number }).__servedPageAsked =
  () =>
    queryClient.getQueryState(deploymentKeys.servedPage())?.dataUpdateCount ??
    0;

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <div className="flex h-svh flex-col bg-background">
        <UpdateBanner />
        <h1 className="p-4 font-semibold text-2xl" data-below="">
          Start a conversation
        </h1>
      </div>
    </QueryClientProvider>,
  );
