// Prévia do tour do onboarding (#809). Atlas, 12/12. NÃO VAI PARA O GIT.
import "@/styles.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { Tour } from "@/components/first-run/tour/tour";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n, { setLocale } from "@/i18n";
import type { TourStep } from "@/lib/first-run/areas";
import { queryClient } from "@/query-client";

const q = new URLSearchParams(location.search);
const real = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input).replace(/^https?:\/\/[^/]+/, "");
  if (!path.startsWith("/api/")) return real(input, init);
  if (path === "/api/approvals")
    return Response.json({
      enabled: true,
      preferences: { mode: q.get("mode") ?? "auto" },
      requests: [],
    });
  if (path === "/api/approvals/preferences")
    return Response.json(JSON.parse(String(init?.body)));
  if (path === "/api/me/model-accounts/providers")
    return Response.json({
      providers: [
        ["anthropic", "Claude", "anthropic", null],
        ["openai", "ChatGPT", "openai-api", "openai-codex"],
        ["gemini", "Gemini", "gemini", "antigravity-plan"],
        ["deepseek", "DeepSeek", "deepseek", null],
      ].map(([vendor, label, keyProvider, subscriptionProvider]) => ({
        vendor,
        label,
        keyProvider,
        subscriptionProvider,
        perPersonKey: true,
        acceptsSubscription: subscriptionProvider !== null,
        available: true,
      })),
    });
  if (path === "/api/me/model-accounts")
    return Response.json({ accounts: [], strategies: {} });
  if (path.startsWith("/api/plugins"))
    return Response.json({
      catalogue: [
        { key: "notion" },
        { key: "gmail-mcp" },
        { key: "google-calendar" },
        { key: "bling" },
      ],
      servers: [],
    });
  if (path.startsWith("/api/connections"))
    return Response.json({ connections: [] });
  return Response.json({});
}) as typeof fetch;

function App() {
  const [step, setStep] = useState<TourStep>(
    (q.get("step") as TourStep) ?? "team",
  );
  return <Tour onDone={() => setStep("team")} onStep={setStep} step={step} />;
}
void setLocale((q.get("lang") as "pt-BR" | "en") ?? "pt-BR").then(() =>
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <TooltipProvider>
          <App />
        </TooltipProvider>
      </I18nextProvider>
    </QueryClientProvider>,
  ),
);
