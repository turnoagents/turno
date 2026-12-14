import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { PendingSkillProposals } from "@/components/learning/pending-proposals";
import i18n from "@/i18n";
import "@/styles.css";

/**
 * "O que aprendi com você", with a pending proposal waiting, for the #115 fatia 2 photos.
 *
 * DRAWN FROM THE REAL COMPONENT. The block is `PendingSkillProposals`, exactly what the settings page
 * renders at the top; the route answers with the shapes the server sends (`GET
 * /api/plugins/skills`), including the `status` this screen filters on. Approving on the photo is the
 * same call the test asserts.
 *
 * The page's own heading and description are drawn here too, so the photo shows where on the page the
 * block sits rather than a floating card.
 */

const ORIGIN = "http://openbot.test";

const SKILLS = {
  skills: [
    {
      slug: "relatorio-semanal",
      title: "Relatório semanal",
      summary: "Como montar o resumo de sexta para o time.",
      instructions:
        "1. Leia os números da semana no painel de vendas.\n2. Compare com a semana anterior e diga o que mudou.\n3. Escreva três parágrafos, em português, sem jargão.\n4. Termine com uma lista do que precisa de decisão.",
      status: "pending",
    },
    {
      slug: "resumo-de-reuniao",
      title: "Resumo de reunião",
      summary: "Transforma a transcrição em decisões e pendências.",
      instructions:
        "1. Liste as decisões tomadas.\n2. Liste o que ficou pendente e quem ficou responsável.\n3. Não invente nada que não esteja na transcrição.",
      status: "pending",
    },
    {
      slug: "ata-de-reuniao",
      title: "Ata de reunião",
      summary: "Já aprovada.",
      instructions: "Resuma.",
      status: "active",
    },
  ],
};

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  const path = url.startsWith(ORIGIN) ? new URL(url).pathname : url;
  if (path === "/api/plugins/skills/proposals")
    return Response.json({
      proposals: SKILLS.skills.filter((skill) => skill.status === "pending"),
    });
  if (path === "/api/agents") return Response.json({ agents: [] });
  return new Response(null, { status: 200 });
}) as typeof fetch;

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});

function Page() {
  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <main className="mx-auto max-w-3xl bg-background px-6 py-10 text-foreground">
          <h1 className="mb-1 text-2xl font-semibold tracking-tight">
            O que aprendi com você
          </h1>
          <p className="mb-6 max-w-[60ch] text-sm text-muted-foreground">
            Os seus agentes aprendem com as conversas e sugerem habilidades
            novas. Cada sugestão espera a sua aprovação.
          </p>
          <PendingSkillProposals />
        </main>
      </I18nextProvider>
    </QueryClientProvider>
  );
}

await i18n.changeLanguage("pt-BR");
createRoot(document.getElementById("root") as HTMLElement).render(<Page />);
