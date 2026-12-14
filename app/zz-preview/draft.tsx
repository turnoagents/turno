// Prévia do cartão de edição antes de enviar (#800). Atlas, 12/12. NÃO VAI PARA O GIT.
import "@/styles.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n, { setLocale } from "@/i18n";
import { queryClient } from "@/query-client";

const q = new URLSearchParams(location.search);
const kind = q.get("kind") ?? "email";
const real = window.fetch.bind(window);
const AGENT = {
  id: "atlas",
  name: "Atlas",
  title: "CTO",
  roleDescription: "",
  avatarSeed: "atlas",
  avatarImageUrl: null,
  visibility: "private",
  endpoint: null,
  builtIn: false,
  hasAuth: true,
  hasCallbackToken: false,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};
const draft =
  kind === "email"
    ? {
        kind: "email",
        recipient: "Marina Costa · marina@clientealfa.com.br",
        subject: "Proposta de renovação 2027",
        body: "Prezada Marina,\n\nConforme alinhado, segue em anexo a proposta de renovação para 2027, com reajuste de 4,2% e o mesmo escopo de atendimento.\n\nFicamos à disposição para quaisquer esclarecimentos.\n\nAtenciosamente,\nAna",
        revision: "d1",
      }
    : {
        kind: "message",
        recipient: "Marina Costa · +55 11 98765-4321",
        body: "Oi, Marina! Acabei de mandar a proposta de renovação no seu e-mail. Qualquer dúvida, me chama por aqui",
        revision: "d2",
      };
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input).replace(/^https?:\/\/[^/]+/, "");
  if (!path.startsWith("/api/")) return real(input, init);
  if (path === "/api/approvals")
    return Response.json({
      enabled: true,
      rules: [],
      teamRules: [],
      questions: [],
      requests: [
        {
          id: "r1",
          status: "pending",
          createdAt: "2026-12-12T10:00:00Z",
          decidedAt: null,
          editableDraft: true,
          action: {
            botId: "atlas",
            toolRef:
              kind === "email"
                ? "mcp/gmail/GMAIL_SEND_EMAIL"
                : "mcp/whatsapp/whatsapp_send_message",
            effect: "external",
            scope: "s",
            threadId: "t",
            toolCallId: "c1",
            account:
              kind === "email" ? "ana@minhaempresa.com.br" : undefined,
            args: {},
            target: null,
            policy: { behaviour: "ask", source: "kind", reason: "" },
          },
        },
      ],
    });
  if (path === "/api/agents") return Response.json({ agents: [AGENT] });
  if (path === "/api/approvals/r1/draft") return Response.json(draft);
  return Response.json({});
}) as typeof fetch;

void setLocale((q.get("lang") as "pt-BR" | "en") ?? "pt-BR").then(() =>
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <TooltipProvider>
          <div className="mx-auto max-w-[760px] p-6 max-sm:p-3">
            <InlineApproval toolCallId="c1" fallback={null} />
          </div>
        </TooltipProvider>
      </I18nextProvider>
    </QueryClientProvider>,
  ),
);
