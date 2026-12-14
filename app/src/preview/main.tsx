import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import i18n, { ensureLocaleLoaded } from "@/i18n";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { PreviewApp } from "./preview";
import "@/styles.css";
import "./preview.css";

/*
 * The preview is in Portuguese unless the page asks for English with `?lang=en`: the site's iframe
 * passes it on its /en/ pages. The app's own components follow `i18n`; the preview's fixtures
 * (`tx` in preview.tsx) follow it too.
 */
const language =
  new URLSearchParams(window.location.search).get("lang") === "en"
    ? "en"
    : "pt-BR";
await ensureLocaleLoaded(language);
await i18n.changeLanguage(language);
document.documentElement.lang = language;

/*
 * The composer asks the deployment whether dictation exists. The preview has no server, so the
 * answer is already here and is never allowed to go stale into a request.
 */
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: false,
  selfHostBanner: false,
  localEvaluation: true,
  edition: "personal",
  transcription: false,
  voice: false,
  projects: false,
  agentAvatar: true,
});
queryClient.setQueryDefaults(deploymentKeys.capabilities(), {
  staleTime: Number.POSITIVE_INFINITY,
  retry: false,
});

/*
 * The preview has no router and no app pages behind it, so an app link (the composer's approval
 * shield goes to /settings/approvals) would leave the frame for a 404. Every same-origin link stays put.
 */
document.addEventListener(
  "click",
  (event) => {
    const link = (event.target as Element | null)?.closest?.("a[href]");
    if (!link) return;
    const url = new URL((link as HTMLAnchorElement).href, location.href);
    if (url.origin === location.origin) event.preventDefault();
  },
  true,
);

const root = document.getElementById("root");
if (!root) throw new Error("The preview root is missing.");

/*
 * O MESMO PROVIDER QUE A APP MONTA (#457). O `ToolActivity`, que a prévia desenha para a pílula
 * "Usou o navegador", lê os pedidos de aprovação por react-query; sem provider, a linha rebenta com
 * "No QueryClient set" e a pílula não aparece. O cliente é o da app, já configurado em `query-client`.
 */
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <PreviewApp />
    </QueryClientProvider>
  </StrictMode>,
);
