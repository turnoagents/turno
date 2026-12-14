import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SkillRevisionRow } from "@/components/channels/skill-revision-row";
import i18n from "@/i18n";
import "@/styles.css";

/**
 * The revision line, drawn from the real component in a page of its own, for the acceptance photos.
 *
 * DRAWN FROM THE REAL COMPONENT AND THE REAL CONTRACT SHAPES. The line fetches
 * `GET /api/plugins/skills/:slug/revisions/:version` when "Ver o que mudou" is pressed, so this file
 * answers that route (and `/api/plugins`, `/api/me`) with the shapes the server sends. Stubbing
 * inside the component instead would photograph something nobody ships.
 *
 * It is also the whole conversation the line lives in: a person's sentence, the Bot's answer and the
 * line between them, so the photo shows the weight the line has in a transcript.
 */

const ORIGIN = "http://openbot.test";
const V4 = "a".repeat(64);
const V3 = "b".repeat(64);

const BEFORE = {
  title: "Ciclo de entrega",
  summary: "Do rascunho à publicação, com a checagem de cada passo.",
  instructions:
    "# Ciclo de entrega\n\n1. Confira a lista de pendências da semana.\n2. Escreva o rascunho com o tom da casa.\n3. Peça a revisão de quem escreveu o texto anterior.\n4. Publique e avise o canal do time.",
};
const AFTER = {
  title: "Ciclo de entrega",
  summary:
    "Do rascunho à publicação, com a checagem de cada passo e o aceite em 1440 e 390.",
  instructions:
    "# Ciclo de entrega\n\n1. Confira a lista de pendências da semana.\n2. Escreva o rascunho com o tom da casa.\n3. Peça a revisão de quem escreveu o texto anterior.\n4. Confira a página em 1440 e em 390, no claro e no escuro.\n5. Publique e avise o canal do time.",
};

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input), ORIGIN);
  const version = /\/revisions\/([a-f0-9]+)/.exec(url.pathname)?.[1];
  if (version)
    return Response.json({
      slug: "ciclo-de-entrega",
      version: V4,
      previousVersion: V3,
      // The route answers the revision as the server does: the text before and the text after.
      previous: BEFORE,
      current: AFTER,
    });
  if (url.pathname === "/api/plugins")
    return Response.json({
      servers: [],
      catalogue: [],
      skills: [
        {
          id: "s1",
          slug: "ciclo-de-entrega",
          title: "Ciclo de entrega",
          summary: AFTER.summary,
          instructions: AFTER.instructions,
          origin: "created",
          ownerUserId: "me",
          installedBy: null,
          grantedTo: [],
          tools: [],
        },
      ],
    });
  if (url.pathname === "/api/me")
    return Response.json({
      user: {
        id: "me",
        email: "me@turno.local",
        name: "Eu",
        role: "admin",
        onboarding: null,
      },
    });
  return Response.json({});
}) as typeof fetch;

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});

function Conversation() {
  return (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <div className="mx-auto flex max-w-2xl flex-col gap-4 bg-background p-6 text-foreground">
          <p className="ml-auto max-w-[80%] rounded-2xl bg-muted px-4 py-2 text-sm">
            Anota o que aprendemos no aceite de hoje na habilidade de entrega.
          </p>
          <SkillRevisionRow
            revision={{
              type: "skill_revised",
              slug: "ciclo-de-entrega",
              title: "Ciclo de entrega",
              version: V4,
              previousVersion: V3,
              at: "2026-11-14T09:09:00.000Z",
            }}
          />
          <p className="max-w-[80%] text-sm">
            Anotei. O aceite agora pede a checagem em 1440 e em 390, no claro e
            no escuro, antes de publicar.
          </p>
        </div>
      </QueryClientProvider>
    </I18nextProvider>
  );
}

function Page() {
  // The line's name is a router `Link`, so the fixture has the two routes it could point at.
  const rootRoute = createRootRoute();
  const conversation = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: Conversation,
  });
  const skills = createRoute({
    getParentRoute: () => rootRoute,
    path: "/capabilities/skills",
    component: () => <p>Habilidades</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([conversation, skills]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return <RouterProvider router={router} />;
}

const root = createRoot(document.getElementById("root")!);
void i18n.changeLanguage("pt-BR").then(() => root.render(<Page />));
