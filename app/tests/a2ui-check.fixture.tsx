import type { Message } from "@ag-ui/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n, { ensureLocaleLoaded } from "@/i18n";
import { generativeUiProviderOptions, PRODUCT_UI } from "@/lib/copilot/a2ui";
import { withCurrentA2uiVersions } from "@/lib/copilot/thread-messages";
import {
  TurnoChatConfigurationProvider,
  TurnoChatProvider,
} from "@/lib/turno-chat";

/**
 * The three surfaces #101 asks for, each drawn the way the runtime delivers it — a
 * `generative-ui-surface` activity — inside the real conversation:
 *
 *   `?case=tabela`  a table
 *   `?case=form`    a form that submits, with the values it sends
 *   `?case=painel`  a panel: a title, a row of figures, a chart and a list
 *
 * `a2ui-check.test.ts` bundles this page and walks it at 1440 and 390, light and dark, in pt-BR.
 */
const asked = new URLSearchParams(location.search).get("case") ?? "tabela";
const theme = new URLSearchParams(location.search).get("theme");
if (theme === "dark") document.documentElement.classList.add("dark");

type Component = Record<string, unknown> & { id: string; component: string };

const SURFACES: Record<
  string,
  { ask: string; components: Component[]; model: Record<string, unknown> }
> = {
  tabela: {
    ask: "Monte uma tabela com as salas disponíveis, o andar e os lugares.",
    model: {},
    components: [
      { id: "root", component: "Card", child: "body" },
      {
        id: "body",
        component: "Column",
        children: ["title", "caption", "table"],
        gap: 3,
      },
      {
        id: "title",
        component: "Title",
        text: "Salas disponíveis",
        size: "lg",
      },
      {
        id: "caption",
        component: "Text",
        text: "Dados de exemplo. Confirme a sala antes de reservar.",
        color: "secondary",
        size: "sm",
      },
      {
        id: "table",
        component: "Table",
        caption: "Três salas no terceiro andar",
        columns: ["Sala", "Andar", "Lugares"],
        rows: [
          ["Ipê", "3º", 8],
          ["Araucária", "5º", 12],
          ["Jatobá", "2º", 4],
        ],
      },
    ],
  },
  form: {
    ask: "Faça um formulário para eu reservar uma sala.",
    model: { nome: "", pessoas: 2 },
    components: [
      { id: "root", component: "Card", child: "body" },
      {
        id: "body",
        component: "Column",
        children: ["title", "form"],
        gap: 3,
      },
      {
        id: "title",
        component: "Title",
        text: "Reservar uma sala",
        size: "lg",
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
    ],
  },
  painel: {
    ask: "Monte um painel com o resumo do mês, um gráfico e a lista de pendências.",
    model: {},
    components: [
      { id: "root", component: "Card", child: "body" },
      {
        id: "body",
        component: "Column",
        children: ["title", "figures", "chart", "list"],
        gap: 4,
      },
      { id: "title", component: "Title", text: "Resumo do mês", size: "lg" },
      {
        id: "figures",
        component: "Row",
        gap: 4,
        children: ["f1", "f2", "f3"],
      },
      { id: "f1", component: "Column", gap: 1, children: ["f1v", "f1l"] },
      { id: "f1v", component: "Title", text: "R$ 48.200", size: "md" },
      {
        id: "f1l",
        component: "Text",
        text: "Receita",
        color: "secondary",
        size: "sm",
      },
      { id: "f2", component: "Column", gap: 1, children: ["f2v", "f2l"] },
      { id: "f2v", component: "Title", text: "312", size: "md" },
      {
        id: "f2l",
        component: "Text",
        text: "Pedidos",
        color: "secondary",
        size: "sm",
      },
      { id: "f3", component: "Column", gap: 1, children: ["f3v", "f3l"] },
      { id: "f3v", component: "Title", text: "7", size: "md" },
      {
        id: "f3l",
        component: "Text",
        text: "Pendências",
        color: "secondary",
        size: "sm",
      },
      {
        id: "chart",
        component: "Chart",
        chartType: "bar",
        title: "Receita por semana",
        xKey: "semana",
        series: ["receita"],
        // No `format`: this is the surface #135 is about. Without one the SDK drew the axis from the
        // raw number ("15000"), beside a card whose figures read "R$ 48.200".
        data: [
          { semana: "Semana 1", receita: 9800 },
          { semana: "Semana 2", receita: 11200 },
          { semana: "Semana 3", receita: 13400 },
          { semana: "Semana 4", receita: 15000 },
        ],
      },
      {
        id: "list",
        component: "List",
        // Inline items: `List` takes its rows here, not child component ids.
        items: [
          { label: "Faturas em atraso", value: 3 },
          { label: "Contratos a renovar", value: 2 },
          { label: "Reembolsos a aprovar", value: 2 },
        ],
      },
    ],
  },
  /*
   * #135, o outro caminho: `format: "currency"` era formatado com `Intl.NumberFormat("en-US")` fixo,
   * entao o eixo dizia "$15K" numa tela em portugues. A moeda e o locale nao sao a mesma coisa: o
   * modelo pediu reais, e o eixo deve dizer "R$ 15 mil".
   */
  moeda: {
    ask: "Mostre a receita por semana em reais, com format de moeda.",
    model: {},
    components: [
      { id: "root", component: "Card", child: "body" },
      { id: "body", component: "Column", children: ["title", "chart"], gap: 4 },
      {
        id: "title",
        component: "Title",
        text: "Receita por semana",
        size: "lg",
      },
      {
        id: "chart",
        component: "Chart",
        chartType: "bar",
        title: "Receita por semana",
        xKey: "semana",
        series: [{ key: "receita", label: "Receita" }],
        format: "currency",
        currency: "BRL",
        data: [
          { semana: "Semana 1", receita: 9800 },
          { semana: "Semana 2", receita: 11200 },
          { semana: "Semana 3", receita: 13400 },
          { semana: "Semana 4", receita: 15000 },
        ],
      },
    ],
  },
  /*
   * #135, o caso dos decimais. Com `maximumFractionDigits: 0` no caminho sem `format`, 0,25 virava
   * "0" e 3,7 virava "4": o eixo mentia sobre o valor. A superfície existe para provar que o número
   * pequeno continua decimal.
   */
  decimais: {
    ask: "Mostre uma taxa pequena por semana, sem format.",
    model: {},
    components: [
      { id: "root", component: "Card", child: "body" },
      { id: "body", component: "Column", children: ["title", "chart"], gap: 4 },
      { id: "title", component: "Title", text: "Taxa por semana", size: "lg" },
      {
        id: "chart",
        component: "Chart",
        chartType: "bar",
        title: "Taxa por semana",
        xKey: "semana",
        series: ["taxa"],
        data: [
          { semana: "Semana 1", taxa: 0.25 },
          { semana: "Semana 2", taxa: 0.7 },
          { semana: "Semana 3", taxa: 3.7 },
          { semana: "Semana 4", taxa: 9.5 },
        ],
      },
    ],
  },
  /*
   * #135, Atlas's second review: `format: "number"` has the same rounding as the path with no
   * `format` had. It fell into the same `maximumFractionDigits: 0`, so a decimal series became whole
   * numbers: 0,25 read "0" and 3,7 read "4". A number is not a currency, so it keeps up to two
   * decimals instead of none.
   */
  numero: {
    ask: "Mostre uma taxa por semana com format de número.",
    model: {},
    components: [
      { id: "root", component: "Card", child: "body" },
      { id: "body", component: "Column", children: ["title", "chart"], gap: 4 },
      { id: "title", component: "Title", text: "Taxa por semana", size: "lg" },
      {
        id: "chart",
        component: "Chart",
        chartType: "bar",
        title: "Taxa por semana",
        xKey: "semana",
        series: ["taxa"],
        format: "number",
        data: [
          { semana: "Semana 1", taxa: 0.25 },
          { semana: "Semana 2", taxa: 3.7 },
        ],
      },
    ],
  },
  invalido: {
    ask: "Monte um cartão com um componente que não existe.",
    model: {},
    components: [
      { id: "root", component: "Card", child: "body" },
      { id: "body", component: "Column", children: ["title", "thing"], gap: 3 },
      {
        id: "title",
        component: "Title",
        text: "Cartão com defeito",
        size: "lg",
      },
      {
        id: "thing",
        component: "NaoExiste",
        text: "Isto não devia aparecer",
      },
    ],
  },
  /*
   * Three broken pieces in one surface (#107, Atlas 15/11). A person must read ONE sentence, not
   * three: the count is the model's problem, not theirs. The valid title stays, so this also proves
   * the single notice does not cost the rest of the surface.
   */
  invalidos: {
    ask: "Monte um cartão com três componentes que não existem.",
    model: {},
    components: [
      { id: "root", component: "Card", child: "body" },
      {
        id: "body",
        component: "Column",
        children: ["title", "um", "dois", "tres"],
        gap: 3,
      },
      { id: "title", component: "Title", text: "Três defeitos", size: "lg" },
      { id: "um", component: "NaoExiste" },
      { id: "dois", component: "OutroNao" },
      { id: "tres", component: "TerceiroNao" },
    ],
  },
  /*
   * A surface with nothing valid in it. The notice takes the surface's own place: no card is drawn
   * around a single line of small text, which would read as an empty card.
   */
  quebrada: {
    ask: "Monte uma interface que não existe.",
    model: {},
    components: [
      { id: "root", component: "NaoExiste" },
      { id: "outro", component: "TambemNao" },
    ],
  },
};

const surface =
  SURFACES[asked] ?? (SURFACES.tabela as (typeof SURFACES)["tabela"]);

const message: Message = {
  id: `activity-${asked}`,
  role: "activity",
  activityType: "generative-ui-surface",
  content: {
    surfaceId: "superficie",
    target: "chat",
    catalogId: PRODUCT_UI.id,
    status: "ready",
    rejected: [],
    operations: [
      {
        version: "1.0",
        createSurface: {
          surfaceId: "superficie",
          catalogId: PRODUCT_UI.id,
          dataModel: surface.model,
        },
      },
      {
        version: "1.0",
        updateComponents: {
          surfaceId: "superficie",
          components: surface.components,
        },
      },
    ],
  },
};

// The person's language, as `main.tsx` settles it from `openbot.locale` before the app draws. The
// catalog is loaded first: changing the language alone leaves pt-BR with no strings, and the
// translated notice would draw in English.
await ensureLocaleLoaded("pt-BR");
await i18n.changeLanguage("pt-BR");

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
        <TurnoChatConfigurationProvider
          agentId="default"
          threadId={`thread-${asked}`}
        >
          <TooltipProvider>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                height: "100vh",
              }}
            >
              <ChatTranscript
                /*
                 * Through the same reader the channel uses when it restores a conversation: the
                 * surface's known components are drawn and the unknown one, if there is one, is
                 * replaced by its notice before the SDK sees it.
                 */
                messages={withCurrentA2uiVersions([
                  { id: "u1", role: "user", content: surface.ask },
                  message,
                ])}
                restoring={false}
              />
            </div>
          </TooltipProvider>
        </TurnoChatConfigurationProvider>
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
}
