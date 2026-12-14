import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { ToolLine } from "@/components/channels/tool-line";
import { RoutinesList } from "@/components/routines/routines-list";
import i18n from "@/i18n";
import "@/styles.css";

/**
 * The delete questions and the file step the UP-DELETE report photographs, drawn from the real
 * components.
 *
 * `?case=solo` is the personal edition's conversation question, which must not talk about everybody;
 * `?case=routine` is the routines list with its delete dialog opened on the routine by pressing the
 * row's own Delete, so the question is the one a person sees; `?case=arquivo` is a file step that did
 * not happen beside one that did.
 */

const asked = new URLSearchParams(location.search).get("case");
const personal = asked === "solo";

/** The routines list's one routine, named as its row shows it. */
const ROUTINE = {
  id: "routine-1",
  agentId: "lead-desk",
  schedule: "Weekdays at 09:00",
  timezone: "Europe/Madrid",
  instruction: "Send me a summary of yesterday's new leads",
  title: "Corujices",
  channel: {
    id: "conversation-1",
    name: "Lead Desk",
    title: "Leads",
    gone: false,
  },
  enabled: true,
  nextRunAt: "2099-01-01T08:00:00.000Z",
  lastRun: null,
};

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const path = new URL(String(input), "http://x").pathname;
  if (path === "/api/capabilities")
    return Response.json({
      edition: personal ? "personal" : "team",
      workspaceMode: personal ? "solo" : "company",
      projects: false,
      knowledge: false,
      learning: "off",
    });
  if (path === "/api/routines")
    return Response.json({
      routines: [ROUTINE],
      sweep: { lastSweptAt: null, working: false },
    });
  if (path.endsWith("/runs")) return Response.json({ runs: [] });
  if (path.startsWith("/api/agents")) return Response.json({ agents: [] });
  return Response.json({});
}) as typeof fetch;

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});

/**
 * The routines list, and — when `press` — the dialog its own Delete opens, so the question shot is the
 * one a person sees after pressing that row.
 */
function OpenRoutineDelete({ press }: { press: boolean }) {
  useEffect(() => {
    if (!press) return;
    const click = () => {
      const button = [...document.querySelectorAll("button")].find((element) =>
        element.getAttribute("aria-label")?.startsWith("Apagar"),
      );
      if (button) button.click();
      else requestAnimationFrame(click);
    };
    click();
  }, [press]);
  return <RoutinesList />;
}

/** The routines list, inside the router it draws its links through. */
function Routines({ press }: { press: boolean }) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <OpenRoutineDelete press={press} />,
    }),
  });
  return <RouterProvider router={router as never} />;
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <div className="flex min-h-svh items-center justify-center bg-background p-6 text-foreground">
          {asked === "solo" ? (
            <DeleteConversationDialog
              channelId="c1"
              onOpenChange={() => {}}
              open
              title="Ciclo de entrega"
            />
          ) : asked === "arquivo" ? (
            <div className="w-full max-w-lg">
              <ToolLine
                failed
                failedLabel="Didn't save a file"
                label="Saved a file"
              />
              <ToolLine label="Saved a file" />
            </div>
          ) : (
            <Routines press={asked !== "rotinas"} />
          )}
        </div>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

void i18n.changeLanguage("pt-BR");
