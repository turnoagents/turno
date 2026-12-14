// Prévia do cartão de SSH (#815). Atlas, 12/12. NÃO VAI PARA O GIT.
import "@/styles.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { I18nextProvider, useTranslation } from "react-i18next";
import i18n, { setLocale } from "@/i18n";
import {
  HostApprovalCard,
  serverSshAction,
} from "@/components/approvals/host-guard-card";
import { agentListQueryOptions } from "@/lib/agents/queries";

const q = new URLSearchParams(location.search);
const qc = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});
qc.setQueryData(agentListQueryOptions().queryKey, [
  { id: "atlas", name: "Atlas" },
] as never);
const command = `apt-get update
apt-get install -y nginx certbot python3-certbot-nginx
systemctl enable --now nginx
ufw allow 'Nginx Full'
certbot --nginx -d app.exemplo.com.br --non-interactive --agree-tos -m ops@exemplo.com.br
nginx -t
systemctl reload nginx`;

function Cards() {
  const { t } = useTranslation();
  const b = q.get("state") === "b";
  const args = {
    host: "vps-hetzner",
    user: "root",
    port: 22,
    secretName: "VPS_SSH_KEY",
    command,
    resetHostKey: b,
  };
  return (
    <div
      className="flex min-h-screen items-start justify-center p-6 max-sm:p-3"
      data-ready="1"
    >
      <HostApprovalCard
        action={serverSshAction(args, t)}
        agentId="atlas"
        onApprove={() => {}}
        onDecline={() => {}}
      />
    </div>
  );
}
void setLocale((q.get("lang") as "pt-BR" | "en") ?? "pt-BR").then(() =>
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={qc}>
      <I18nextProvider i18n={i18n}>
        <Cards />
      </I18nextProvider>
    </QueryClientProvider>,
  ),
);
