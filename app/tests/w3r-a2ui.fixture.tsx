import type { Message } from "@ag-ui/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { generativeUiProviderOptions, PRODUCT_UI } from "@/lib/copilot/a2ui";
import {
  TurnoChatConfigurationProvider,
  TurnoChatProvider,
} from "@/lib/turno-chat";

/**
 * The W3r acceptance interface: a table and a form a Bot draws through `render_ui`, delivered the
 * way the runtime delivers it (a `generative-ui-surface` activity) so CopilotKit's own renderer
 * draws it inside the real conversation.
 *
 * `w3r-a2ui.test.tsx` bundles this page and screenshots it at 1440 and 390, light and dark.
 */
const THREAD = "thread-w3r-a2ui";

type Component = Record<string, unknown> & { id: string; component: string };

const components: Component[] = [
  { id: "root", component: "Card", child: "body" },
  {
    id: "body",
    component: "Column",
    children: ["title", "caption", "table", "form"],
  },
  {
    id: "title",
    component: "Title",
    text: "Reserva de sala",
    size: "lg",
  },
  {
    id: "caption",
    component: "Text",
    text: "Dados de exemplo, não uma reserva real. Confirme os campos abaixo.",
    color: "secondary",
    size: "sm",
  },
  {
    id: "table",
    component: "Table",
    caption: "Salas disponíveis",
    columns: ["Sala", "Andar", "Lugares"],
    rows: [
      ["Ipê", "3º", 8],
      ["Araucária", "5º", 12],
      ["Jatobá", "2º", 4],
    ],
  },
  {
    id: "form",
    component: "Form",
    onSubmit: {
      event: {
        name: "submit",
        context: {
          nome: { "@path": "/nome" },
          pessoas: { "@path": "/pessoas" },
        },
      },
    },
    gap: 4,
    children: ["nome", "pessoas", "enviar"],
  },
  {
    id: "nome",
    component: "TextField",
    label: "Seu nome",
    placeholder: "Como devemos chamar você?",
    value: { "@path": "/nome" },
    required: true,
  },
  {
    id: "pessoas",
    component: "TextField",
    label: "Pessoas",
    variant: "number",
    value: { "@path": "/pessoas" },
  },
  {
    id: "enviar",
    component: "Button",
    label: "Confirmar reserva",
    variant: "primary",
    submit: true,
  },
];

const message: Message = {
  id: "activity-w3r",
  role: "activity",
  activityType: "generative-ui-surface",
  content: {
    surfaceId: "reserva",
    target: "chat",
    catalogId: PRODUCT_UI.id,
    status: "ready",
    rejected: [],
    operations: [
      {
        version: "1.0",
        createSurface: {
          surfaceId: "reserva",
          catalogId: PRODUCT_UI.id,
          dataModel: { nome: "", pessoas: 2 },
        },
      },
      {
        version: "1.0",
        updateComponents: { surfaceId: "reserva", components },
      },
    ],
  },
};

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider
        runtimeUrl="/api/runtime"
        {...generativeUiProviderOptions(true)}
      >
        <TurnoChatConfigurationProvider agentId="default" threadId={THREAD}>
          <TooltipProvider>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                height: "100vh",
              }}
            >
              <ChatTranscript
                messages={[
                  {
                    id: "u1",
                    role: "user",
                    content:
                      "Monte uma reserva de sala com a tabela de salas e um formulário para eu confirmar.",
                  },
                  message,
                ]}
                restoring={false}
              />
            </div>
          </TooltipProvider>
        </TurnoChatConfigurationProvider>
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
}
