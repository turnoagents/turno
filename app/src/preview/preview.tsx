import type { TFunction } from "i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BotTurnoFace } from "@/components/agents/bot-turno-face";
import { BoardCard } from "@/components/board/board-card";
import { Composer, type ComposerDraft } from "@/components/channels/composer";
import { ConversationModelMenu } from "@/components/channels/conversation-model-menu";
import { ReasoningRow, SourcesRow } from "@/components/channels/reasoning-row";
import {
  ToolActivity,
  type ToolGroup,
} from "@/components/channels/tool-activity";
import { ToolLine } from "@/components/channels/tool-line";
import { DecisionCard } from "@/components/decisions/decision-card";
import {
  WsLabel,
  WsSection,
  wsIconButton,
} from "@/components/frame/workspace-parts";
import { PageColumn, PageHeader } from "@/components/layout/page-parts";
import { BrandMark as VendorMark } from "@/components/marks/brand-mark";
import { Icon } from "@/components/ui/icon";
import i18n from "@/i18n";
import { icons } from "@/lib/icons";
import type { ModelPick } from "@/lib/models/effort";
import type { ModelCatalogue } from "@/lib/models/queries";
import type { ResearchSource } from "@/lib/plugins/research-results";
import { EN_TEXT } from "./preview-en";

/**
 * The site's app preview.
 *
 * It draws the real family (`BotTurnoFace`), the real brand mark, the real tool line, the real
 * decision card and the real composer, with fixtures instead of a server. The shell around them is
 * preview-only: there is no router, auth or API here, and an agent click swaps the fixture
 * conversation instead of navigating.
 */

type PreviewAgent = {
  id: string;
  name: string;
  role: string;
  seed: string;
  unread?: boolean;
};

type Turn =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  /*
   * A research answer (#457): the text a person reads and the sources it cites, drawn by the real
   * `SourcesRow`. It exists here so the preview shows the marks of the sites a source is from, which
   * is the whole of what #457 changed — the same component the transcript draws.
   */
  | { kind: "answer"; text: string; sources: readonly ResearchSource[] }
  /*
   * The thinking before the answer, drawn by the real `ReasoningRow` in the same order the transcript
   * uses: it comes before the answer, and it is part of what a person sees (#457 review by the CEO).
   */
  | { kind: "reasoning"; text: string }
  /*
   * WHAT THE BOT DID IN THE BROWSER (#457). The real `ToolActivity` with one navigation step, drawn
   * so the pill — which is where a single site's mark appears — is in a capture. `toolCall` and the
   * result are the shapes the transcript carries, not a drawing made for the preview.
   */
  | { kind: "browsed"; url: string; title: string }
  | {
      kind: "step";
      app: string;
      appName: string;
      label: string;
      detail?: string;
    };

const AGENTS: PreviewAgent[] = [
  {
    id: "lia",
    name: "Lia",
    role: "Líder",
    seed: "turno2:squircle:smirk:headset:coral",
  },
  {
    id: "ana",
    name: "Ana",
    role: "Atendimento",
    seed: "turno2:circle:calm:none:blue",
    unread: true,
  },
  {
    id: "bruno",
    name: "Bruno",
    role: "Comercial",
    seed: "turno2:egg:bright:glasses:amber",
  },
  {
    id: "clara",
    name: "Clara",
    role: "Financeiro",
    seed: "turno2:cloud:chill:clipboard:teal",
  },
  {
    id: "davi",
    name: "Davi",
    role: "Marketing",
    seed: "turno2:hexagon:focus:grid:orange",
    unread: true,
  },
  {
    id: "nina",
    name: "Nina",
    role: "Pesquisa",
    seed: "turno2:circle:bright:none:violet",
  },
];

const MODEL_CATALOGUE: ModelCatalogue = {
  provider: "anthropic",
  source: "claude",
  exposure: "all",
  default: "claude-opus-5-5",
  choosable: true,
  usable: true,
  models: [
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      vendor: "anthropic",
      provider: "anthropic",
      account: {
        id: "claude-marina",
        label: "Claude da Marina",
        via: "subscription",
      },
      efforts: ["low", "medium", "high", "max"],
      defaultEffort: "high",
      isNew: true,
      tier: "current",
    },
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      provider: "openai",
      account: {
        id: "chatgpt-marina",
        label: "ChatGPT da Marina",
        via: "subscription",
      },
      efforts: ["low", "medium", "high", "max"],
      defaultEffort: "medium",
      isNew: true,
      tier: "current",
    },
    {
      id: "gpt-6-astra",
      label: "GPT-6 Astra",
      vendor: "openai",
      provider: "openai",
      account: {
        id: "chatgpt-marina",
        label: "ChatGPT da Marina",
        via: "subscription",
      },
      // The picker's "not in your plan" row (#379 R04): the provider lists it, the plan refuses it.
      notInPlan: true,
      efforts: ["low", "medium", "high", "max"],
      tier: "current",
    },
  ],
};

/** The model menu's catalogue, with the account labels in the page's language. */
const modelCatalogue = (): ModelCatalogue => ({
  ...MODEL_CATALOGUE,
  models: MODEL_CATALOGUE.models.map((model) => ({
    ...model,
    account: model.account
      ? { ...model.account, label: tx(model.account.label) }
      : model.account,
  })),
});

const START_MODEL: ModelPick = { model: "claude-opus-5-5", effort: "high" };

type Approval = {
  by: string;
  title: string;
  caption: string;
  details: readonly (readonly [string, string])[];
  approve: string;
  approveText: string;
  decline: string;
  declineText: string;
  after: { approved: Turn[]; declined: Turn[] };
};

type Script = { turns: Turn[]; approval?: Approval; idle: Status };
type Status = "working" | "waiting" | "done";
type Decision = "waiting" | "approved" | "declined";

const step = (
  app: string,
  appName: string,
  label: string,
  detail?: string,
): Turn => ({
  kind: "step",
  app,
  appName,
  label,
  detail,
});

/*
 * AS FONTES DA REFERÊNCIA (#457), para as capturas.
 *
 * São os oito domínios do print do CEO (web.dev, developer.mozilla.org, 1password.com,
 * developer.apple.com, auth0.com, docs.github.com, help.okta.com, en.wikipedia.org), mais um que
 * ninguém tem logo, para a captura do globo. O texto é o da referência, porque é ele que mostra o
 * cartão a ler bem com uma linha só.
 */
const REFERENCE_SOURCES: readonly ResearchSource[] = [
  {
    url: "https://web.dev/articles/passkey-form-autofill",
    site: "web.dev",
    title: "Sign in with a passkey through form autofill",
  },
  {
    url: "https://developer.mozilla.org/en-US/docs/Web/API/Web_Authentication_API",
    site: "developer.mozilla.org",
    title: "Web Authentication API",
  },
  {
    url: "https://blog.1password.com/passkeys-save-sign-in/",
    site: "1password.com",
    title: "Save and sign in with passkeys",
  },
  {
    url: "https://developer.apple.com/passkeys/",
    site: "developer.apple.com",
    title: "Passkeys",
  },
  {
    url: "https://auth0.com/docs/authenticate/passwordless/authentication-methods/passkeys",
    site: "auth0.com",
    title: "Passkeys",
  },
  {
    url: "https://docs.github.com/en/authentication/authenticating-with-a-passkey/about-passkeys",
    site: "docs.github.com",
    title: "About passkeys",
  },
  {
    url: "https://help.okta.com/oie/en-us/content/topics/identity-engine/authenticators/configure-fido2-webauthn.htm",
    site: "help.okta.com",
    title: "Configure the FIDO2 (WebAuthn) authenticator",
  },
  {
    url: "https://en.wikipedia.org/wiki/WebAuthn",
    site: "en.wikipedia.org",
    title: "WebAuthn",
  },
  {
    url: "https://example.com/notes-on-passkeys",
    site: "example.com",
    title: "Notes on passkeys from an unknown site",
  },
];

/** Which of the three reference cases the preview shows, by the address (`?research=1|8|unknown`). */
/*
 * THE BROWSER CASE (#457): one page opened, which is where the pill's mark comes from. Chosen by the
 * address (`?research=browser`) like the three source cases, so one capture shows the pill alone.
 */
const BROWSER_CASE = {
  url: "https://www.google.com/",
  title: "Google",
};

const RESEARCH_CASE: {
  case: string;
  sources: readonly ResearchSource[];
} = (() => {
  const at =
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("research");
  if (at === "browser") return { case: "browser", sources: [] };
  if (at === "1") return { case: "1", sources: REFERENCE_SOURCES.slice(0, 1) };
  if (at === "unknown")
    return {
      case: "unknown",
      sources: [REFERENCE_SOURCES[8] as ResearchSource],
    };
  return { case: "8", sources: REFERENCE_SOURCES.slice(0, 8) };
})();

/**
 * A CONVERSA DA PESQUISA (#457), montada a partir do caso que o endereço pede.
 *
 * `?research=browser` mostra a pílula "Usou o navegador" sozinha, que é o estado em que a marca de um
 * único site aparece. Os outros três (`1`, `8`, `unknown`) mostram a linha de fontes e os cartões, com
 * o raciocínio antes da resposta, como no transcript. Antes, o passo de navegação ficava em todos os
 * casos e aparecia nas capturas de fontes, onde não é o que se quer ver.
 */
const REFERENCE_SCRIPT: Script = (() => {
  const question = {
    kind: "user" as const,
    text: "Como lançar passkeys sem trancar ninguém do lado de fora?",
  };
  if (RESEARCH_CASE.case === "browser")
    return {
      idle: "done",
      turns: [
        { kind: "user", text: "Confere a página do Google para mim." },
        {
          kind: "browsed",
          url: BROWSER_CASE.url,
          title: BROWSER_CASE.title,
        },
      ],
    };
  return {
    idle: "done",
    turns: [
      question,
      {
        kind: "reasoning",
        text: "Comparando as fontes\nOito páginas, de web.dev a en.wikipedia.org: todas concordam que a passkey entra ao lado da senha.\n\nSeparando o que muda\nSó o segundo caminho confiável decide se a senha pode sair.",
      },
      {
        kind: "answer",
        text: "Passkeys entram ao lado do que já existe, nunca no lugar: ofereça logo depois que a pessoa provar quem é, e deixe o navegador preencher. Faça a senha opcional só quando a conta tiver um segundo caminho confiável.",
        sources: RESEARCH_CASE.sources,
      },
    ],
  };
})();

const SCRIPTS: Record<string, Script> = {
  lia: {
    idle: "waiting",
    turns: [
      {
        kind: "user",
        text: "Lia, fecha o relatório de outubro até sexta. Puxa as vendas, confere os e-mails dos clientes e avisa quem estiver atrasado.",
      },
      { kind: "assistant", text: "Combinado. Vou dividir com o time." },
      step(
        "google-sheets",
        "Planilhas Google",
        "Clara consultou a planilha de outubro",
        "Vendas e metas",
      ),
      step(
        "gmail",
        "Gmail",
        "Ana leu os e-mails dos clientes",
        "Conversas da semana",
      ),
      step(
        "whatsapp",
        "WhatsApp",
        "Clara preparou os lembretes de cobrança",
        "3 clientes em atraso",
      ),
      step(
        "notion",
        "Notion",
        "Registrei o resumo do mês",
        "Relatório de outubro",
      ),
      {
        kind: "assistant",
        text: "O relatório está no Notion. Três clientes estão em atraso, R$ 4.870 no total. Os lembretes estão prontos, mas só envio com o seu sim.",
      },
    ],
    approval: {
      by: "Lia",
      title: "Enviar os lembretes de cobrança?",
      caption: "Nada foi enviado ainda. A Lia envia pelo WhatsApp da empresa.",
      details: [
        ["Clientes", "Padaria Silva, Oficina Lemos e Estúdio Aurora"],
        ["Canal", "WhatsApp"],
        ["Texto", "Lembrete amigável de pagamento"],
      ],
      approve: "Enviar lembretes",
      approveText: "A Lia envia os 3 lembretes e avisa o time.",
      decline: "Não enviar",
      declineText: "Nada é enviado; a Lia pode ajustar o texto.",
      after: {
        approved: [
          step(
            "whatsapp",
            "WhatsApp",
            "Enviou 3 lembretes de cobrança",
            "Padaria Silva, Oficina Lemos, Estúdio Aurora",
          ),
          {
            kind: "assistant",
            text: "Pronto, enviei os 3 lembretes. Aviso você assim que pagarem.",
          },
        ],
        declined: [
          {
            kind: "assistant",
            text: "Combinado, não enviei nada. Quer que eu deixe o texto mais curto antes?",
          },
        ],
      },
    },
  },
  ana: {
    idle: "waiting",
    turns: [
      { kind: "user", text: "Ana, como está o atendimento hoje?" },
      step(
        "whatsapp",
        "WhatsApp",
        "Respondeu 12 clientes",
        "Prazos e entregas",
      ),
      step(
        "notion",
        "Notion",
        "Consultou a base de respostas",
        "Política de trocas",
      ),
      {
        kind: "assistant",
        text: "Respondi todo mundo. Sobrou um caso para você: a Padaria Silva quer trocar um pedido fora do prazo.",
      },
    ],
    approval: {
      by: "Ana",
      title: "Aceitar a troca fora do prazo?",
      caption:
        "A Padaria Silva é cliente há 3 anos. O pedido venceu há 4 dias.",
      details: [
        ["Cliente", "Padaria Silva"],
        ["Pedido", "Nº 1.284"],
        ["Canal", "WhatsApp"],
      ],
      approve: "Aceitar a troca",
      approveText: "A Ana avisa o cliente e abre a troca.",
      decline: "Manter a política",
      declineText: "A Ana explica a política de trocas com educação.",
      after: {
        approved: [
          step(
            "whatsapp",
            "WhatsApp",
            "Avisou a Padaria Silva",
            "Troca aceita",
          ),
          {
            kind: "assistant",
            text: "Avisei a Padaria Silva e abri a troca. Eles agradeceram.",
          },
        ],
        declined: [
          step(
            "whatsapp",
            "WhatsApp",
            "Explicou a política de trocas",
            "Padaria Silva",
          ),
          {
            kind: "assistant",
            text: "Expliquei a política com cuidado e ofereci 10% na próxima compra.",
          },
        ],
      },
    },
  },
  bruno: {
    idle: "waiting",
    turns: [
      { kind: "user", text: "Bruno, o que está parado no funil?" },
      step(
        "hubspot",
        "HubSpot",
        "Encontrou 4 propostas sem resposta",
        "Há mais de 7 dias",
      ),
      step(
        "gmail",
        "Gmail",
        "Escreveu um retorno para cada uma",
        "Com a proposta anexa",
      ),
      {
        kind: "assistant",
        text: "Quatro propostas esfriaram. A maior pediu o checklist de segurança no dia 2 e não recebeu. Escrevi os retornos e anexei o checklist.",
      },
    ],
    approval: {
      by: "Bruno",
      title: "Enviar os 4 retornos por e-mail?",
      caption: "Cada e-mail cita a proposta e pergunta o próximo passo.",
      details: [
        ["Propostas", "4, somando R$ 38.600"],
        ["Canal", "Gmail"],
        ["Anexo", "Checklist de segurança"],
      ],
      approve: "Enviar retornos",
      approveText: "O Bruno envia e acompanha as respostas.",
      decline: "Não enviar",
      declineText: "Os rascunhos ficam no Gmail para você revisar.",
      after: {
        approved: [
          step("gmail", "Gmail", "Enviou 4 retornos", "Propostas paradas"),
          {
            kind: "assistant",
            text: "Enviados. Aviso você quando alguém responder.",
          },
        ],
        declined: [
          {
            kind: "assistant",
            text: "Ok, deixei os 4 rascunhos no Gmail para você revisar.",
          },
        ],
      },
    },
  },
  clara: {
    idle: "done",
    turns: [
      { kind: "user", text: "Clara, quanto falta receber este mês?" },
      step(
        "google-sheets",
        "Planilhas Google",
        "Somou os boletos em aberto",
        "Outubro",
      ),
      step("gmail", "Gmail", "Leu os comprovantes recebidos", "Últimos 7 dias"),
      {
        kind: "assistant",
        text: "Faltam R$ 12.340 em 9 boletos. Três já venceram e estão com a Lia para a cobrança.",
      },
    ],
  },
  /*
   * A pesquisa da referência: uma resposta com oito fontes e uma com uma só, para as capturas de
   * "8 fontes" (fechado e aberto) e "1 fonte". O nono site não tem logo e cai no globo.
   */
  nina: REFERENCE_SCRIPT,
  davi: {
    idle: "working",
    turns: [
      { kind: "user", text: "Davi, prepara os posts da semana." },
      step("notion", "Notion", "Leu o calendário de conteúdo", "Semana 46"),
      step(
        "canva",
        "Canva",
        "Montou 3 artes no modelo da marca",
        "Feed e stories",
      ),
      {
        kind: "assistant",
        text: "Os 3 posts estão prontos no Canva. Quer revisar antes de eu agendar?",
      },
    ],
  },
};

const STATUS_LABEL: Record<Status, string> = {
  working: "Trabalhando",
  waiting: "Aguardando você",
  done: "Concluído",
};

/** How long each turn waits before it shows: the request at once, steps at a working pace. */
const delayFor = (turn: Turn | undefined) =>
  !turn ? 0 : turn.kind === "user" ? 350 : turn.kind === "step" ? 950 : 1300;

type View =
  | "agents"
  | "routines"
  | "tasks"
  | "skills"
  | "knowledge"
  | "connections"
  | "settings";

function agentOptions() {
  return AGENTS.map((agent) => ({
    id: agent.id,
    name: agent.name,
    description: tx(agent.role),
    avatarSeed: agent.seed,
    avatarImageUrl: null,
  }));
}

function TypingLine({ name }: { name: string }) {
  return (
    <p className="preview-typing px-1 py-2 text-muted-foreground text-sm">
      {name} {tx("está organizando")}
      <span aria-hidden>…</span>
    </p>
  );
}

function Bubble({
  turn,
}: {
  turn: Extract<Turn, { kind: "user" | "assistant" }>;
}) {
  const mine = turn.kind === "user";
  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div
        className="max-w-[86%]"
        data-align={mine ? "end" : "start"}
        data-slot="bubble"
        data-variant={mine ? undefined : "ghost"}
      >
        <div className="whitespace-pre-wrap" data-slot="bubble-content">
          {tx(turn.text)}
        </div>
      </div>
    </div>
  );
}

/** A research answer: what it says, then the sources it cites, with their sites' marks. */
function Answer({ turn }: { turn: Extract<Turn, { kind: "answer" }> }) {
  return (
    <div className="space-y-1">
      <Bubble turn={{ kind: "assistant", text: turn.text }} />
      <div className="pl-1">
        <SourcesRow sources={turn.sources} />
      </div>
    </div>
  );
}

/** The thinking before an answer: the same folded row the transcript draws. */
function Thinking({ turn }: { turn: Extract<Turn, { kind: "reasoning" }> }) {
  return (
    <div className="pl-1" data-testid="preview-reasoning">
      {/* `tx` como todo o texto da fixture: em `?lang=en` a linha vem do `preview-en.ts`. */}
      <ReasoningRow live={false} text={tx(turn.text)} />
    </div>
  );
}

/** One browser step, as the transcript folds it: the pill, with the site's mark when there is one. */
function Browsed({ turn }: { turn: Extract<Turn, { kind: "browsed" }> }) {
  const group: ToolGroup = {
    kind: "tools",
    id: `browsed-${turn.url}`,
    steps: [
      {
        kind: "tool",
        id: `nav-${turn.url}`,
        toolCall: {
          id: `nav-${turn.url}`,
          type: "function",
          function: {
            name: "computer_navigate",
            arguments: JSON.stringify({ url: turn.url }),
          },
        },
        result: JSON.stringify({ ok: true, url: turn.url, title: turn.title }),
      },
    ],
  };
  return (
    <div className="pl-1" data-testid="preview-browser">
      <ToolActivity active={false} group={group} />
    </div>
  );
}

function Step({ turn }: { turn: Extract<Turn, { kind: "step" }> }) {
  return (
    <div className="pl-1">
      <ToolLine
        detail={turn.detail ? tx(turn.detail) : undefined}
        icon={
          <VendorMark className="size-4" id={turn.app} name={turn.appName} />
        }
        label={tx(turn.label)}
      />
    </div>
  );
}

/**
 * Fixture text is written in Portuguese, the preview's own language. In English (`?lang=en`) each
 * string is looked up here and falls back to itself, so a line without a translation shows as
 * written instead of breaking.
 */
const tx = (pt: string): string =>
  i18n.language.startsWith("en") ? (EN_TEXT[pt] ?? pt) : pt;

const VIEW_TITLE: Record<View, string> = {
  agents: "Agents",
  routines: "Routines",
  tasks: "Tasks",
  skills: "Skills",
  knowledge: "Files",
  connections: "Plugins",
  settings: "Settings",
};

/** Spaces: group conversations. Each opens its lead agent's thread in the preview. */
const SPACES = [
  { id: "fechamento", name: "Fechamento", lead: "lia", ago: 4 },
  { id: "campanha", name: "Campanha", lead: "davi", ago: 3 },
] as const;

/** How long ago each agent last spoke, in minutes, for the row's time. */
const LAST_SEEN: Record<string, number> = {
  lia: 4,
  ana: 12,
  bruno: 75,
  clara: 130,
  davi: 3,
};

function agoShort(t: TFunction, minutes: number) {
  if (minutes < 60) return t("{{n}}m", { n: minutes });
  return t("{{n}}h", { n: Math.floor(minutes / 60) });
}

/*
 * The measures of the real sidebar (`components/frame/workspace-sidebar.tsx`, #300), kept here because its
 * own rows are not exported and need a router. The tokens are the skin's `--ws-*`.
 */
const wsRow =
  "flex h-8 w-full min-w-0 items-center gap-2.5 rounded-[10px] border border-transparent px-2.5 text-left text-[13px] leading-none text-(--ws-nav) outline-none transition-colors hover:bg-(--ws-hover) hover:text-(--ws-ink) focus-visible:ring-2 focus-visible:ring-ring [&_svg.app-icon]:size-4 [&_svg.app-icon]:shrink-0 [&_svg.app-icon]:text-(--ws-icon)";
const wsRowActive =
  "border-(--ws-row-active-line) bg-(--ws-row-active) text-(--ws-ink) [&_svg.app-icon]:text-(--ws-ink)";

/**
 * The preview's sidebar: the real one, drawn static. The real `WorkspaceSidebar` reads the router,
 * the session and the API, none of which exist here, so this reuses its label, its section, its
 * icons, its tokens and its measures with fixture rows. One component serves the column and the
 * phone's drawer, as in the app.
 */
function PreviewSidebar({
  activeSpace,
  onAgent,
  onCollapse,
  onSpace,
  onView,
  selectedId,
  statusOf,
  unread,
  view,
}: {
  activeSpace: string | null;
  onAgent: (id: string) => void;
  onCollapse: () => void;
  onSpace: (space: (typeof SPACES)[number]) => void;
  onView: (view: View) => void;
  selectedId: string;
  statusOf: (id: string) => Status;
  unread: Set<string>;
  view: View;
}) {
  const { t } = useTranslation();
  const places: {
    id: string;
    icon: typeof icons.workspace.home;
    label: string;
    to?: View;
  }[] = [
    { id: "home", icon: icons.workspace.home, label: t("Home"), to: "agents" },
    {
      id: "tasks",
      icon: icons.workspace.tasks,
      label: t("Tasks"),
      to: "tasks",
    },
    {
      id: "routines",
      icon: icons.workspace.routines,
      label: t("Routines"),
      to: "routines",
    },
    { id: "calendar", icon: icons.workspace.calendar, label: t("Calendar") },
    {
      id: "files",
      icon: icons.workspace.folder,
      label: t("Files"),
      to: "knowledge",
    },
    {
      id: "plugins",
      icon: icons.navigation.connections,
      label: t("Plugins"),
      to: "connections",
    },
  ];
  const waiting = unread.size;
  return (
    <div
      className="flex h-full min-h-0 flex-col px-2 pt-3 pb-0.5 [--icon-stroke:1.75]"
      data-testid="ws-sidebar"
    >
      <div className="flex h-8 items-center gap-1 pr-px pl-[5px]">
        <button
          aria-label={t("{{product}} home", { product: "Turno" })}
          className="flex min-w-0 items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => onView("agents")}
          type="button"
        >
          <span
            aria-hidden
            className="grid size-6 shrink-0 place-items-center rounded-full bg-(--ws-brand) text-[11px] leading-none font-semibold text-(--ws-brand-ink)"
          >
            T
          </span>
          <span className="min-w-0 truncate text-[14px] leading-none font-semibold text-(--ws-ink)">
            Turno
          </span>
        </button>
        <span
          aria-hidden
          className={`${wsIconButton} pointer-events-none shrink-0`}
        >
          <icons.workspace.sectionOpen size={16} />
        </span>
        <span className="min-w-0 flex-1" />
        <button
          aria-label={t("Notifications")}
          className={`${wsIconButton} relative`}
          title={t("Notifications")}
          type="button"
        >
          <icons.workspace.notifications size={16} />
          {waiting > 0 ? (
            <span
              aria-hidden
              className="pointer-events-none absolute -top-1 -right-1 grid h-[15px] min-w-[15px] place-items-center rounded-full bg-(--ws-badge) px-[3px] text-[9.5px] leading-none font-semibold text-white ring-2 ring-(--ws-sidebar)"
              data-testid="ws-bell-count"
            >
              {waiting}
            </span>
          ) : null}
        </button>
        <button
          aria-label={t("Search")}
          className={wsIconButton}
          title={t("Search")}
          type="button"
        >
          <icons.action.search size={16} />
        </button>
        <button
          aria-label={t("Hide navigation")}
          className={wsIconButton}
          onClick={onCollapse}
          title={t("Hide navigation")}
          type="button"
        >
          <icons.sidebar.collapse size={16} />
        </button>
      </div>

      <div className="mt-3 flex min-h-0 flex-1 flex-col">
        <nav aria-label={t("Workspace")} className="grid shrink-0 gap-px">
          {places.map((place) => {
            const { to } = place;
            const lit = to !== undefined && to !== "agents" && view === to;
            return (
              <button
                aria-current={lit ? "page" : undefined}
                aria-disabled={to === undefined || undefined}
                className={`${wsRow} ${lit ? wsRowActive : ""}`}
                key={place.id}
                onClick={to ? () => onView(to) : undefined}
                title={to === undefined ? t("Coming soon") : undefined}
                type="button"
              >
                <Icon icon={place.icon} size={16} />
                <span className="min-w-0 flex-1 truncate">{place.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain [scrollbar-color:var(--ws-line)_transparent] [scrollbar-width:thin]">
          <WsSection
            actions={
              <button
                aria-label={t("New space")}
                className={wsIconButton}
                title={t("New space")}
                type="button"
              >
                <icons.workspace.newSpace size={16} />
              </button>
            }
            id="spaces"
            label={t("Spaces")}
          >
            <div className="grid gap-px">
              {SPACES.map((space) => {
                const open = view === "agents" && activeSpace === space.id;
                return (
                  <button
                    aria-current={open ? "page" : undefined}
                    className={`${wsRow} ${open ? wsRowActive : ""}`}
                    key={space.id}
                    onClick={() => onSpace(space)}
                    type="button"
                  >
                    <icons.workspace.channels size={16} />
                    <span className="min-w-0 flex-1 truncate">
                      {tx(space.name)}
                    </span>
                    <span className="shrink-0 text-[11px] whitespace-nowrap text-(--ws-muted) tabular-nums">
                      {agoShort(t, space.ago)}
                    </span>
                  </button>
                );
              })}
            </div>
          </WsSection>

          <WsSection id="agents" label={t("Agents")}>
            <div className="grid gap-0.5">
              {AGENTS.map((agent) => {
                const active =
                  view === "agents" &&
                  activeSpace === null &&
                  agent.id === selectedId;
                const status = statusOf(agent.id);
                return (
                  <button
                    aria-current={active ? "page" : undefined}
                    className={`flex min-h-8 w-full min-w-0 items-center gap-2.5 rounded-[10px] border border-transparent px-2.5 text-left text-[13px] leading-none font-medium text-(--ws-ink) outline-none transition-colors hover:bg-(--ws-hover) focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-full ${
                      active
                        ? "border-(--ws-row-active-line) bg-(--ws-row-active) hover:bg-(--ws-row-active)"
                        : ""
                    }`}
                    data-testid="preview-agent"
                    key={agent.id}
                    onClick={() => onAgent(agent.id)}
                    title={`${agent.name} — ${tx(agent.role)}`}
                    type="button"
                  >
                    <span aria-hidden className="relative flex size-5 shrink-0">
                      <BotTurnoFace
                        decorative
                        name={agent.name}
                        seed={agent.seed}
                        size={20}
                        state={status === "done" ? "idle" : status}
                      />
                      <span
                        className={`absolute -top-[1.5px] -right-[1.5px] size-[6px] rounded-full ring-[1.5px] ${
                          active
                            ? "ring-(--ws-row-active)"
                            : "ring-(--ws-sidebar)"
                        } ${
                          status === "waiting"
                            ? "bg-(--ws-away)"
                            : "bg-(--ws-online)"
                        } ${status === "working" ? "animate-pulse" : ""}`}
                        data-state={status}
                      />
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {agent.name}
                    </span>
                    {unread.has(agent.id) ? (
                      <span
                        aria-label={t("Unread")}
                        className="size-[6px] shrink-0 rounded-full bg-(--ws-badge)"
                        role="img"
                      />
                    ) : null}
                    <span className="shrink-0 text-[11px] font-normal whitespace-nowrap text-(--ws-muted) tabular-nums">
                      {agoShort(t, LAST_SEEN[agent.id] ?? 5)}
                    </span>
                  </button>
                );
              })}
            </div>
          </WsSection>
        </div>
      </div>

      <div className="mt-3 shrink-0">
        <section aria-label={t("People")}>
          <WsLabel>{t("People")}</WsLabel>
          <div className="flex h-8 min-w-0 items-center gap-2 px-2.5">
            <span
              aria-hidden
              className="grid size-5 shrink-0 place-items-center rounded-full border border-(--ws-line) text-[8px] leading-none font-medium text-(--ws-muted) uppercase"
            >
              RS
            </span>
            <span className="min-w-0 flex-1 truncate text-[12.5px] leading-none text-(--ws-ink)">
              Rafael Souza
            </span>
            <span className="shrink-0 text-[10.5px] leading-none text-(--ws-muted) tabular-nums">
              {agoShort(t, 25 * 60)}
            </span>
          </div>
        </section>
      </div>
      <div className="flex h-11 shrink-0 items-center gap-1 pr-[4px] pl-[3px]">
        <button
          aria-label={t("Account")}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => onView("settings")}
          type="button"
        >
          <span
            aria-hidden
            className="grid size-[26px] shrink-0 place-items-center rounded-full bg-(--ws-user) text-[11px] leading-none font-medium text-(--ws-user-ink)"
          >
            M
          </span>
          <span className="min-w-0 truncate text-[13px] leading-none font-medium text-(--ws-ink)">
            Marina
          </span>
        </button>
      </div>
    </div>
  );
}

export function PreviewApp() {
  const reducedMotion = useMemo(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    [],
  );
  const [view, setView] = useState<View>("agents");
  const [unread, setUnread] = useState<Set<string>>(
    new Set(AGENTS.filter((agent) => agent.unread).map((agent) => agent.id)),
  );
  const { t } = useTranslation();
  const [mobileOpen, setMobileOpen] = useState(false);
  /*
   * O AGENTE INICIAL VEM DO ENDEREÇO (#457). Uma captura de 390 não tem a barra lateral à vista, e
   * abri-la e clicar num agente seria um passo a mais para apanhar um estado que o endereço sabe
   * dizer: `?agent=nina`.
   */
  const [selectedId, setSelectedId] = useState(() => {
    const at =
      typeof window === "undefined"
        ? null
        : new URLSearchParams(window.location.search).get("agent");
    return AGENTS.some((agent) => agent.id === at) ? (at as string) : "lia";
  });
  const [collapsed, setCollapsed] = useState(false);
  const [activeSpace, setActiveSpace] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [model, setModel] = useState<ModelPick>(START_MODEL);
  const [goal, setGoal] = useState("");
  const [extra, setExtra] = useState<Record<string, Turn[]>>({});
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [visible, setVisible] = useState<Record<string, number>>({});
  const scrollRef = useRef<HTMLDivElement>(null);

  const selected = AGENTS.find((agent) => agent.id === selectedId) ?? AGENTS[0];
  const script = SCRIPTS[selectedId] ?? { turns: [], idle: "done" as Status };
  const turns = [...script.turns, ...(extra[selectedId] ?? [])];
  const shownCount = visible[selectedId] ?? 1;
  const shown = turns.slice(0, shownCount);
  const revealing = shownCount < turns.length;
  const decision: Decision = decisions[selectedId] ?? "waiting";
  const scriptDone = shownCount >= script.turns.length;

  const statusOf = (id: string): Status => {
    const sc = SCRIPTS[id];
    if (!sc) return "done";
    if (sc.approval)
      return (decisions[id] ?? "waiting") === "waiting" ? "waiting" : "done";
    return sc.idle;
  };

  // Reveal the next turn at a working pace; a step or answer shows "typing" while it waits.
  const total = turns.length;
  const nextDelay = delayFor(turns[shownCount]);
  useEffect(() => {
    if (view !== "agents") return;
    if (reducedMotion) {
      setVisible((v) => ({ ...v, [selectedId]: total }));
      return;
    }
    if (shownCount >= total) return;
    const timer = window.setTimeout(
      () =>
        setVisible((v) => ({
          ...v,
          [selectedId]: (v[selectedId] ?? 1) + 1,
        })),
      nextDelay,
    );
    return () => window.clearTimeout(timer);
  }, [selectedId, shownCount, total, nextDelay, view, reducedMotion]);

  // Keep the newest turn in view while the conversation grows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll follows the visible count.
  useEffect(() => {
    const element = scrollRef.current;
    if (element)
      element.scrollTo({
        top: element.scrollHeight,
        behavior: reducedMotion ? "auto" : "smooth",
      });
  }, [shownCount, selectedId, decision, pending]);

  const chooseAgent = (id: string) => {
    setView("agents");
    setSelectedId(id);
    setUnread((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
    // A conversation still waiting replays from the request, so the work is seen happening.
    if ((decisions[id] ?? "waiting") === "waiting" && !extra[id]?.length) {
      setVisible((v) => ({ ...v, [id]: 1 }));
    }
    setMobileOpen(false);
  };

  const decide = (value: string) => {
    const approval = script.approval;
    if (!approval) return;
    const result: Decision = value === "approved" ? "approved" : "declined";
    const at = selectedId;
    setDecisions((d) => ({ ...d, [at]: result }));
    setVisible((v) => ({
      ...v,
      [at]: SCRIPTS[at].turns.length + (extra[at]?.length ?? 0),
    }));
    setExtra((e) => ({
      ...e,
      [at]: [...(e[at] ?? []), ...approval.after[result]],
    }));
  };

  const submit = async (draft: ComposerDraft) => {
    if (!draft.text.trim()) return;
    const at = selectedId;
    const before = turns.length;
    setExtra((e) => ({
      ...e,
      [at]: [
        ...(e[at] ?? []),
        { kind: "user", text: draft.text },
        {
          kind: "assistant",
          text: "Anotado. Já estou cuidando disso e volto com o próximo passo.",
        },
      ],
    }));
    setVisible((v) => ({ ...v, [at]: before + 1 }));
    setPending(true);
    window.setTimeout(() => setPending(false), 1300);
  };

  const approval = script.approval;
  const approvalCard =
    view === "agents" && approval && scriptDone ? (
      <DecisionCard
        answer={
          decision === "waiting"
            ? undefined
            : {
                label:
                  decision === "approved"
                    ? tx("Aprovado por Marina")
                    : tx("Recusado por Marina"),
                choice:
                  decision === "approved"
                    ? tx(approval.approve)
                    : tx(approval.decline),
                tone: decision === "approved" ? "positive" : "negative",
              }
        }
        caption={tx(approval.caption)}
        onSubmit={decide}
        options={[
          {
            value: "approved",
            label: tx(approval.approve),
            description: tx(approval.approveText),
          },
          {
            value: "declined",
            label: tx(approval.decline),
            description: tx(approval.declineText),
          },
        ]}
        title={tx(approval.title)}
      >
        <dl className="grid grid-cols-[minmax(0,8rem)_1fr] gap-x-3 gap-y-1.5 text-sm">
          {approval.details.map(([label, value]) => (
            <div className="contents" key={label}>
              <dt className="text-muted-foreground">{tx(label)}</dt>
              <dd className="min-w-0">{tx(value)}</dd>
            </div>
          ))}
        </dl>
      </DecisionCard>
    ) : null;

  const panel =
    view === "agents" ? null : view === "tasks" ? (
      <PreviewBoard />
    ) : (
      <PreviewPanel view={view} />
    );
  const headerStatus = statusOf(selectedId);

  const sidebar = (
    <PreviewSidebar
      activeSpace={activeSpace}
      onAgent={(id) => {
        setActiveSpace(null);
        chooseAgent(id);
        setMobileOpen(false);
      }}
      onCollapse={() => {
        setCollapsed(true);
        setMobileOpen(false);
      }}
      onSpace={(space) => {
        setActiveSpace(space.id);
        chooseAgent(space.lead);
        setMobileOpen(false);
      }}
      onView={(next) => {
        setActiveSpace(null);
        setView(next);
        setMobileOpen(false);
      }}
      selectedId={selectedId}
      statusOf={statusOf}
      unread={unread}
      view={view}
    />
  );

  return (
    <div className="preview-app flex h-svh overflow-hidden bg-background text-foreground">
      <aside
        aria-label={t("Sidebar")}
        className={`shrink-0 overflow-hidden bg-(--ws-sidebar) transition-[width] duration-200 ease-out motion-reduce:transition-none max-lg:hidden ${collapsed ? "w-0" : "w-[215px] border-r border-(--ws-line)"}`}
        data-state={collapsed ? "closed" : "open"}
        data-testid="preview-sidebar"
        inert={collapsed}
      >
        <div className="h-full w-[215px]">{sidebar}</div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-(--app-line) bg-(--app-topbar) px-3">
          <button
            aria-label={t("Open navigation")}
            className={`${wsIconButton} size-8 lg:hidden`}
            onClick={() => setMobileOpen(true)}
            type="button"
          >
            <Icon icon={icons.sidebar.menu} size={20} />
          </button>
          {collapsed ? (
            <button
              aria-label={t("Show navigation")}
              className={`${wsIconButton} size-8 max-lg:hidden`}
              onClick={() => setCollapsed(false)}
              type="button"
            >
              <Icon icon={icons.sidebar.expand} size={18} />
            </button>
          ) : null}
          {view === "agents" ? (
            <>
              {/*
               * THE BREADCRUMB IS THE FIRST TO LEAVE ON A PHONE (#151). "Agentes ›" says where the
               * person is, which the drawer they just came from already said; its room is what
               * lets the model keep part of its name beside the badge. Unchanged from `sm` up.
               */}
              <span className="hidden text-(--app-label) text-xs sm:inline">
                {t("Agents")}
              </span>
              <span
                aria-hidden
                className="hidden text-(--app-label) text-xs sm:inline"
              >
                ›
              </span>
              <span aria-hidden className="contents">
                <BotTurnoFace
                  decorative
                  name={selected.name}
                  seed={selected.seed}
                  size={26}
                  state={
                    revealing
                      ? "working"
                      : headerStatus === "done"
                        ? "done"
                        : headerStatus
                  }
                />
              </span>
              {/* The conversation's own name is the last thing to give way: capped, never squeezed. */}
              <span className="max-w-[7rem] shrink-0 truncate font-medium text-sm">
                {selected.name}
              </span>
              <span className="min-w-0 shrink-[0.5] truncate text-(--app-label) text-xs">
                {tx(selected.role)}
              </span>
              <span className="ml-1 shrink-0 whitespace-nowrap rounded-full border border-(--app-line) px-2 py-0.5 text-(--app-label) text-[11px]">
                {revealing ? tx("Trabalhando") : tx(STATUS_LABEL[headerStatus])}
              </span>
            </>
          ) : (
            <span className="font-medium text-sm">{t(VIEW_TITLE[view])}</span>
          )}
          {/* The model lives in the conversation header's right end (CEO, 13/11), not over the thread. */}
          {view === "agents" ? (
            /*
             * THE MODEL IS THE FIRST TO GIVE WAY (#151). It shrinks before the role does, and
             * `min-w-0` is what lets it shrink at all: without it a flex item keeps its content's
             * width and pushes the bar past the phone's edge.
             */
            <div className="ml-auto flex min-w-0 shrink items-center">
              <ConversationModelMenu
                catalogue={modelCatalogue()}
                onChange={setModel}
                value={model}
              />
            </div>
          ) : null}
        </header>

        <main className="relative flex min-h-0 flex-1 flex-col" data-page>
          {panel ?? (
            <>
              <div
                className="preview-thread mx-auto w-full max-w-[1120px] flex-1 space-y-4 overflow-y-auto py-4"
                style={{ paddingInline: "var(--conversation-gutter)" }}
                ref={scrollRef}
              >
                {shown.slice(0, script.turns.length).map((turn, index) => {
                  const key = `${index}-${turn.kind}`;
                  if (turn.kind === "step")
                    return <Step key={key} turn={turn} />;
                  if (turn.kind === "answer")
                    return <Answer key={key} turn={turn} />;
                  if (turn.kind === "reasoning")
                    return <Thinking key={key} turn={turn} />;
                  if (turn.kind === "browsed")
                    return <Browsed key={key} turn={turn} />;
                  return <Bubble key={key} turn={turn} />;
                })}
                {approvalCard ? (
                  <div data-testid="preview-approval">{approvalCard}</div>
                ) : null}
                {shown.slice(script.turns.length).map((turn, index) => {
                  const key = `x${index}-${turn.kind}`;
                  if (turn.kind === "step")
                    return <Step key={key} turn={turn} />;
                  if (turn.kind === "answer")
                    return <Answer key={key} turn={turn} />;
                  if (turn.kind === "reasoning")
                    return <Thinking key={key} turn={turn} />;
                  if (turn.kind === "browsed")
                    return <Browsed key={key} turn={turn} />;
                  return <Bubble key={key} turn={turn} />;
                })}
                {revealing && turns[shownCount]?.kind !== "user" ? (
                  <TypingLine name={selected.name} />
                ) : null}
              </div>
              <div
                className="mx-auto w-full max-w-[1120px] shrink-0 pb-4"
                data-slot="composer-column"
                style={{ paddingInline: "var(--conversation-gutter)" }}
              >
                <Composer
                  agents={agentOptions()}
                  recipient={t("Message {{name}}", { name: selected.name })}
                  autoFocus={false}
                  className="relative mt-auto w-full"
                  commands={[]}
                  compact
                  onSubmit={submit}
                  pending={pending}
                  previewGoal={{ value: goal, onSave: setGoal }}
                />
              </div>
            </>
          )}
        </main>
      </div>

      {mobileOpen ? (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <button
            aria-label={t("Hide navigation")}
            className="absolute inset-0 bg-black/30"
            onClick={() => setMobileOpen(false)}
            type="button"
          />
          <aside
            aria-label={t("Sidebar")}
            className="relative w-[252px] max-w-[85vw] border-r border-(--ws-line) bg-(--ws-sidebar) shadow-xl"
            data-testid="preview-drawer"
          >
            {sidebar}
          </aside>
        </div>
      ) : null}
    </div>
  );
}

const PANELS: Record<
  Exclude<View, "agents" | "tasks">,
  {
    title: string;
    hint: string;
    rows: { icon?: string; name: string; meta: string; tag?: string }[];
  }
> = {
  routines: {
    title: "Rotinas",
    hint: "Tarefas que os agentes fazem sozinhos, no horário certo.",
    rows: [
      {
        name: "Cobrança semanal",
        meta: "Clara · Toda segunda, às 9h",
        tag: "Ativa",
      },
      { name: "Resumo do dia", meta: "Lia · Dias úteis, às 18h", tag: "Ativa" },
      {
        name: "Posts da semana",
        meta: "Davi · Toda sexta, às 10h",
        tag: "Ativa",
      },
      {
        name: "Funil parado",
        meta: "Bruno · Dias úteis, às 9h",
        tag: "Pausada",
      },
    ],
  },
  skills: {
    title: "Habilidades",
    hint: "Instruções passo a passo que você escreveu ou que os agentes aprenderam.",
    rows: [
      {
        name: "Cobrança gentil",
        meta: "Como lembrar um cliente sem constranger",
        tag: "Clara, Lia",
      },
      {
        name: "Fechamento do mês",
        meta: "Vendas, metas e resumo no Notion",
        tag: "Lia",
      },
      {
        name: "Trocas e devoluções",
        meta: "Quando aceitar e quando chamar alguém",
        tag: "Ana",
      },
    ],
  },
  knowledge: {
    title: "Conhecimento",
    hint: "O que os agentes sabem da sua empresa: memórias e documentos.",
    rows: [
      {
        name: "A Padaria Silva prefere ser cobrada pelo WhatsApp",
        meta: "Memória · aprendida pela Clara",
      },
      { name: "Política de trocas.pdf", meta: "Documento · usado pela Ana" },
      {
        name: "Tabela de preços 2026.xlsx",
        meta: "Documento · usado pelo Bruno",
      },
    ],
  },
  connections: {
    title: "Conexões",
    hint: "Os apps que os agentes usam. 181 no catálogo.",
    rows: [
      {
        icon: "google-sheets",
        name: "Planilhas Google",
        meta: "Documentos",
        tag: "✓ Conectado",
      },
      {
        icon: "gmail",
        name: "Gmail",
        meta: "E-mail e agenda",
        tag: "✓ Conectado",
      },
      { icon: "whatsapp", name: "WhatsApp", meta: "Canal", tag: "✓ Conectado" },
      {
        icon: "notion",
        name: "Notion",
        meta: "Documentos",
        tag: "✓ Conectado",
      },
      {
        icon: "hubspot",
        name: "HubSpot",
        meta: "Vendas e CRM",
        tag: "✓ Conectado",
      },
      { icon: "canva", name: "Canva", meta: "Design", tag: "Conectar" },
    ],
  },
  settings: {
    title: "Configurações",
    hint: "A sua conta de IA e as preferências do app.",
    rows: [
      {
        icon: "openai",
        name: "ChatGPT da Marina",
        meta: "Conta de IA · assinatura",
        tag: "Padrão",
      },
      {
        icon: "claude",
        name: "Claude da Marina",
        meta: "Conta de IA · assinatura",
      },
      { name: "Aparência", meta: "Tema escuro" },
      {
        name: "Aprovações",
        meta: "Mensagens e pagamentos sempre pedem o seu sim",
      },
    ],
  },
};

function PreviewPanel({ view }: { view: Exclude<View, "agents" | "tasks"> }) {
  const panel = PANELS[view];
  return (
    <PageColumn bar width="standard">
      <PageHeader title={tx(panel.title)} description={tx(panel.hint)} />
      <ul className="mt-5 divide-y divide-(--app-line) rounded-lg border border-(--app-line)">
        {panel.rows.map((row) => (
          <li className="flex items-center gap-3 px-4 py-3" key={row.name}>
            {row.icon ? (
              <VendorMark
                className="size-5 shrink-0"
                id={row.icon}
                name={row.name}
              />
            ) : null}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{tx(row.name)}</span>
              <span className="block truncate text-muted-foreground text-xs">
                {tx(row.meta)}
              </span>
            </span>
            {row.tag ? (
              <span className="shrink-0 rounded-full border border-(--app-line) px-2 py-0.5 text-(--app-label) text-[11px]">
                {tx(row.tag)}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </PageColumn>
  );
}

const BOARD_COLUMNS = [
  {
    name: "Backlog",
    dot: "bg-violet-500",
    items: [
      { agent: "lia", title: "Revisar o fluxo de cobrança", detail: "Alta" },
      { agent: "davi", title: "Planejar posts de novembro", detail: "Média" },
    ],
  },
  {
    name: "Em andamento",
    dot: "bg-sky-500",
    items: [
      {
        agent: "clara",
        title: "Preparar cobranças da semana",
        detail: "Conferindo os pagamentos",
      },
      {
        agent: "davi",
        title: "Criar posts da semana",
        detail: "Montando as artes",
      },
    ],
  },
  {
    name: "Precisa de você",
    dot: "bg-amber-500",
    items: [
      {
        agent: "bruno",
        title: "Atualizar oportunidades no CRM",
        detail: "Aguardando sua aprovação",
      },
    ],
  },
  {
    name: "Concluído",
    dot: "bg-emerald-500",
    items: [
      {
        agent: "ana",
        title: "Responder aos clientes",
        detail: "Concluído hoje",
      },
    ],
  },
  {
    name: "Não terminou",
    dot: "bg-red-400",
    items: [
      {
        agent: "lia",
        title: "Conferir relatório de vendas",
        detail: "Faltam dados do CRM",
      },
    ],
  },
];

function PreviewBoard() {
  const [tab, setTab] = useState(0);
  return (
    <PageColumn bar width="wide">
      <PageHeader
        title={tx("Tarefas")}
        description={tx("Acompanhe o trabalho dos seus agentes.")}
      />
      <div
        role="tablist"
        aria-label={tx("Estado das tarefas")}
        className="mt-5 flex gap-1 overflow-x-auto md:hidden"
      >
        {BOARD_COLUMNS.map((column, index) => (
          <button
            key={column.name}
            type="button"
            role="tab"
            aria-selected={tab === index}
            onClick={() => setTab(index)}
            className={`shrink-0 rounded-md px-3 py-2 text-sm ${tab === index ? "bg-muted font-semibold" : "text-muted-foreground"}`}
          >
            {tx(column.name)} ({column.items.length})
          </button>
        ))}
      </div>
      <div className="mt-5 grid gap-4 md:grid-cols-[repeat(5,minmax(15rem,1fr))] md:overflow-x-auto">
        {BOARD_COLUMNS.map((column, index) => (
          <section
            key={column.name}
            className={`${tab === index ? "block" : "hidden"} min-w-0 rounded-xl bg-muted/40 p-3 md:block ${index === 0 ? "border border-dashed" : ""}`}
          >
            <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
              <span className={`size-2 shrink-0 rounded-full ${column.dot}`} />
              {tx(column.name)}
              <span className="ml-auto rounded-full bg-background px-2 py-0.5 text-xs text-muted-foreground">
                {column.items.length}
              </span>
            </h2>
            <div className="space-y-3">
              {column.items.map((item) => {
                const agent =
                  AGENTS.find((a) => a.id === item.agent) ?? AGENTS[0];
                return (
                  <BoardCard key={item.title}>
                    <div className="flex items-center gap-2">
                      <BotTurnoFace
                        seed={agent.seed}
                        name={agent.name}
                        size={32}
                        decorative
                      />
                      <span className="text-xs text-muted-foreground">
                        {agent.name}
                      </span>
                    </div>
                    <p className="mt-2 font-medium">{tx(item.title)}</p>
                    <p className="mt-2 text-sm text-muted-foreground">
                      {tx(item.detail)}
                    </p>
                  </BoardCard>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </PageColumn>
  );
}
