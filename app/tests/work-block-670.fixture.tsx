import type { Message } from "@ag-ui/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { TurnoChatProvider } from "@/lib/turno-chat";

/**
 * #670 — the work block during and after a turn, as a page for the screenshot script.
 *
 * The conversation is the real transcript and work block. The live line is driven by the same
 * `work` prop the channel passes; the fixture only changes its phrase every 120 ms so the stable
 * line can be captured. The server, the agent and the runtime are not involved.
 */
type State = "running" | "finished" | "loading" | "long";
type Lang = "pt-BR" | "en";
type Theme = "claro" | "escuro";
type Page = Window & {
  __set: (state: State, lang: Lang, theme: Theme) => void;
};
const page = window as unknown as Page;

const WORDS = {
  "pt-BR": {
    person: "Corrija o anexo e cubra com teste.",
    step: "Lendo o arquivo do workspace",
    answer:
      "Pronto. O anexo sumia porque a leitura do histórico limpava o arquivo pendente cedo demais. Corrigi a ordem e cobri o caso com um teste.",
    live: [
      "Lendo notes.md",
      "Rodando os testes",
      "Lendo app.ts",
      "Rodando os testes",
      "Escrevendo a correção",
    ],
  },
  en: {
    person: "Fix the attachment and cover it with a test.",
    step: "Reading the workspace file",
    answer:
      "Done. The attachment disappeared because reading the history cleared the pending file too early. I fixed the order and covered the case with a test.",
    live: [
      "Reading notes.md",
      "Running the tests",
      "Reading app.ts",
      "Running the tests",
      "Writing the fix",
    ],
  },
} as const;

const at = (minute: number, second: number) =>
  new Date(2026, 11, 2, 10, minute, second).toISOString();

function longMessages(lang: Lang): Message[] {
  const words = WORDS[lang];
  const calls = Array.from({ length: 25 }, (_, index) => ({
    id: `long-call-${index}`,
    type: "function" as const,
    function: {
      name: "host_run_command",
      arguments: JSON.stringify({ command: index % 2 ? "bun test" : "ls -la" }),
    },
  }));
  return [
    { id: "u1", role: "user", content: words.person },
    {
      id: "a1",
      role: "assistant",
      content: words.step,
      toolCalls: calls,
    },
    ...calls.map((call, index) => ({
      id: `long-result-${index}`,
      role: "tool" as const,
      toolCallId: call.id,
      content: "ok",
    })),
    ...Array.from({ length: 25 }, (_, index) => ({
      id: `long-reasoning-${index}`,
      role: "reasoning" as const,
      content: `Conferindo o passo ${index + 1} do scroller.`,
    })),
    { id: "a2", role: "assistant" as const, content: words.answer },
  ];
}

function messages(state: State, lang: Lang): Message[] {
  if (state === "long") return longMessages(lang);
  const words = WORDS[lang];
  const calls = Array.from({ length: 12 }, (_, index) => ({
    id: `call-${index}`,
    type: "function" as const,
    function: {
      name: index === 0 ? "computer_read_file" : "host_run_command",
      arguments:
        index === 0
          ? JSON.stringify({ relativePath: "notes.md" })
          : JSON.stringify({ command: index % 2 ? "bun test" : "ls -la" }),
    },
  }));
  const results = calls.flatMap((call, index) =>
    state === "running" && index === calls.length - 1
      ? []
      : [
          {
            id: `result-${index}`,
            role: "tool" as const,
            toolCallId: call.id,
            content: index === 0 ? "the notes" : "ok",
          },
        ],
  );
  return [
    { id: "u1", role: "user", content: words.person },
    {
      id: "a1",
      role: "assistant",
      content: words.step,
      toolCalls: calls,
    },
    ...results,
    ...(state === "finished" || state === "loading"
      ? [
          {
            id: "a2",
            role: "assistant" as const,
            content: words.answer,
          },
        ]
      : []),
  ];
}

function queryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
}
const client = queryClient();
// A clock the capture can read: half a minute in, not the real hours since the fixed date.
const STARTED_AT = Date.now() - 30_000;

function Conversation() {
  const [state, setState] = useState<State>("finished");
  const [lang, setLang] = useState<Lang>("pt-BR");
  const [theme, setTheme] = useState<Theme>("claro");
  const [tick, setTick] = useState(0);
  page.__set = (nextState, nextLang, nextTheme) => {
    setState(nextState);
    setLang(nextLang);
    setTheme(nextTheme);
    setTick(0);
  };
  useEffect(() => {
    void i18n.changeLanguage(lang);
    document.documentElement.lang = lang;
  }, [lang]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "escuro");
  }, [theme]);
  useEffect(() => {
    if (state !== "running") return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 120);
    return () => window.clearInterval(timer);
  }, [state]);

  const words = WORDS[lang];
  const live = words.live[tick % words.live.length] ?? words.live[0];
  return (
    <div className="flex h-svh min-h-0 flex-col bg-background text-foreground">
      <QueryClientProvider client={client}>
        <TurnoChatProvider runtimeUrl="/api/runtime">
          <TooltipProvider>
            <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-4">
              <ChatTranscript
                agent={{ id: "bot-a", name: "Marta" }}
                busy={state === "running"}
                hasEarlier={state === "loading"}
                loadingEarlier={state === "loading"}
                messageTimes={{
                  u1: at(0, 0),
                  a1: at(0, 4),
                  a2: at(4, 0),
                  ...Object.fromEntries(
                    Array.from({ length: 25 }, (_, index) => [
                      `result-${index}`,
                      at(1, index * 4),
                    ]),
                  ),
                }}
                messages={messages(state, lang)}
                onLoadEarlier={() => {}}
                restoring={false}
                threadId="thread-670"
                work={
                  state === "running"
                    ? {
                        agent: { id: "bot-a", name: "Marta" },
                        step: {
                          label: live,
                          labelIsKey: false,
                          actions: 12 + tick,
                          kind: "tool" as const,
                        },
                        startedAt: STARTED_AT,
                        hops: [],
                      }
                    : undefined
                }
              />
            </div>
          </TooltipProvider>
        </TurnoChatProvider>
      </QueryClientProvider>
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<Conversation />);
}
