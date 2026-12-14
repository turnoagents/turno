// Prévia do WhatsApp oficial (#816). Atlas, 12/12. NÃO VAI PARA O GIT.
import "@/styles.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { MessagesPersonal } from "@/components/delivery/messages-personal";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n, { setLocale } from "@/i18n";
import { queryClient } from "@/query-client";

const q = new URLSearchParams(location.search);
const state = q.get("state") ?? "off";
const official = state === "on" || state === "att";
const real = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input).replace(/^https?:\/\/[^/]+/, "");
  if (!path.startsWith("/api/")) return real(input, init);
  if (path.startsWith("/api/delivery/whatsapp-agent/accounts"))
    return Response.json({ accounts: [], activeCount: 1, maxAccounts: 5 });
  if (path === "/api/delivery/whatsapp-agent/connect")
    return Response.json(
      { error: "x", code: "whatsapp_agent_token_invalid" },
      { status: 400 },
    );
  if (path === "/api/delivery")
    return Response.json({
      bindings: official
        ? [
            {
              id: "b1",
              transport: "whatsapp_agent",
              channelId: "ch1",
              agentId: "ag1",
              accountId: "wa1",
              address: "",
              enabled: true,
            },
          ]
        : [],
      accounts: official
        ? [
            {
              id: "wa1",
              transport: "whatsapp_agent",
              mode: "personal",
              label: "WhatsApp Agent",
              maskedExternalId: null,
              status: state === "att" ? "action_required" : "connected",
              errorCode:
                state === "att" ? "whatsapp_agent_token_invalid" : null,
            },
          ]
        : [],
      devices: [],
      deliveries: [],
      available: {
        slack: false,
        teams: false,
        sms: false,
        push: false,
        whatsappPersonal: true,
        whatsappAgent: true,
        telegram: true,
      },
    });
  if (path.startsWith("/api/channels"))
    return Response.json({
      channels: [
        {
          id: "ch1",
          name: "Atlas",
          agentIds: ["ag1"],
          active: true,
          summary: null,
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-12T10:00:00Z",
          pinned: false,
          lastReadAt: null,
        },
      ],
      nextCursor: null,
    });
  if (path.startsWith("/api/agents"))
    return Response.json({
      agents: path.includes("hidden")
        ? []
        : [{ id: "ag1", name: "Atlas", avatarSeed: "atlas" }],
    });
  return Response.json({});
}) as typeof fetch;

void setLocale((q.get("lang") as "pt-BR" | "en") ?? "pt-BR").then(() =>
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <TooltipProvider>
          <div
            className="mx-auto max-w-[820px] px-6 py-8 max-sm:px-4 max-sm:py-5"
            data-shot="1"
          >
            <MessagesPersonal />
          </div>
        </TooltipProvider>
      </I18nextProvider>
    </QueryClientProvider>,
  ),
);
