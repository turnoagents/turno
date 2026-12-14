import type { Message } from "@ag-ui/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { TurnoChatProvider } from "@/lib/turno-chat";

/**
 * #649 — the work block, as a page of its own for the screenshot script.
 *
 * The conversation is the one the Figma draws: a person's message, three step titles, one thought,
 * seven timeline rows and the answer. `window.__set(state, lang, theme)` redraws it in the four
 * states and both languages; the script sets the viewport, opens the block when the state asks for
 * it, and captures.
 */
type State =
  | "working-closed"
  | "working-open"
  | "finished-closed"
  | "finished-open";
type Lang = "pt-BR" | "en";
type Theme = "claro" | "escuro";
type Page = Window & {
  __set: (state: State, lang: Lang, theme: Theme) => void;
};
const page = window as unknown as Page;

const WORDS = {
  "pt-BR": {
    user: "Corrija o anexo que some depois do share_file e cubra com teste.",
    step1: "Procurando onde o share_file é tratado",
    step2: "A leitura do histórico limpa o arquivo pendente cedo demais",
    step3: "Corrigindo e cobrindo com teste",
    thought:
      "O anexo é limpo quando o histórico é lido antes da mensagem chegar. Preciso ver onde isso acontece.",
    answer:
      "Pronto. O anexo sumia porque a leitura do histórico limpava o arquivo pendente antes da mensagem chegar. Agora ele só é limpo depois, e o teste novo cobre o caso.",
    live: "Rodando os testes…",
  },
  en: {
    user: "Fix the attachment that disappears after share_file and cover it with a test.",
    step1: "Finding where share_file is handled",
    step2: "Reading the history clears the pending file too early",
    step3: "Fixing it and covering it with a test",
    thought:
      "The attachment is cleared when the history is read before the message arrives. I need to find where that happens.",
    answer:
      "Done. The attachment disappeared because reading the history cleared the pending file before the message arrived. Now it is cleared only afterwards, and the new test covers the case.",
    live: "Running the tests…",
  },
} as const;

const at = (minute: number, second: number) =>
  new Date(2026, 11, 2, 10, minute, second).toISOString();

const OUTPUT = [
  "✓ shows the attachment after share_file",
  "✓ keeps it after the history read",
  "2 pass · 0 fail",
].join("\n");

function messages(state: State, lang: Lang): Message[] {
  const w = WORDS[lang];
  const working = state.startsWith("working");
  const list: Message[] = [
    { id: "u1", role: "user", content: w.user },
    {
      id: "a1",
      role: "assistant",
      content: w.step1,
      toolCalls: [
        {
          id: "run1",
          type: "function",
          function: {
            name: "host_run_command",
            arguments: JSON.stringify({
              command: 'grep -rn "share_file" app/src',
            }),
          },
        },
        {
          id: "read1",
          type: "function",
          function: {
            name: "host_read_file",
            arguments: JSON.stringify({
              relativePath: "chat-transcript.tsx",
              startLine: 2880,
              lineCount: 81,
            }),
          },
        },
      ],
    },
    {
      id: "t1",
      role: "tool",
      toolCallId: "run1",
      content: "app/src/components/channels/chat-transcript.tsx:2880",
    },
    {
      id: "t2",
      role: "tool",
      toolCallId: "read1",
      content: "2880  function groupToolSteps(…)\n2881  …",
    },
    {
      id: "a2",
      role: "assistant",
      content: w.step2,
    },
    {
      id: "r1",
      role: "reasoning",
      content: w.thought,
    },
    {
      id: "a3",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "read2",
          type: "function",
          function: {
            name: "host_read_file",
            arguments: JSON.stringify({
              relativePath: "channel-history.ts",
              startLine: 140,
              lineCount: 73,
            }),
          },
        },
      ],
    },
    {
      id: "t3",
      role: "tool",
      toolCallId: "read2",
      content: "140  export function readHistory(…) {",
    },
    {
      id: "a4",
      role: "assistant",
      content: w.step3,
      toolCalls: [
        {
          id: "edit1",
          type: "function",
          function: {
            name: "host_edit_file",
            arguments: JSON.stringify({
              relativePath: "channel-history.ts",
              oldText: "clearPending();\nreadHistory();",
              newText:
                "readHistory();\nclearPending();\nif (pending) {\n  keep();\n}\nreturn;\n}",
            }),
          },
        },
        {
          id: "write1",
          type: "function",
          function: {
            name: "host_write_file",
            arguments: JSON.stringify({
              relativePath: "share-file.test.tsx",
              content: Array.from(
                { length: 48 },
                (_, index) => `// ${index + 1}`,
              ).join("\n"),
            }),
          },
        },
        {
          id: "run2",
          type: "function",
          function: {
            name: "host_run_command",
            arguments: JSON.stringify({ command: "bun test share-file" }),
          },
        },
      ],
    },
    {
      id: "t4",
      role: "tool",
      toolCallId: "edit1",
      content: "ok",
    },
    {
      id: "t5",
      role: "tool",
      toolCallId: "write1",
      content: "ok",
    },
  ];
  if (working) return list;
  list.push(
    {
      id: "t6",
      role: "tool",
      toolCallId: "run2",
      content: OUTPUT,
    },
    { id: "a5", role: "assistant", content: w.answer },
  );
  return list;
}

const times = {
  u1: at(0, 0),
  a1: at(0, 4),
  t1: at(0, 5),
  t2: at(0, 6),
  a2: at(0, 8),
  r1: at(0, 10),
  a3: at(0, 18),
  t3: at(0, 22),
  a4: at(0, 30),
  t4: at(0, 33),
  t5: at(0, 34),
  t6: at(3, 58),
  a5: at(4, 0),
} as const;

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function Conversation() {
  const [state, setState] = useState<State>("finished-open");
  const [lang, setLang] = useState<Lang>("pt-BR");
  const [theme, setTheme] = useState<Theme>("claro");
  const startedAt = useRef(Date.now() - 134_000);
  page.__set = (nextState, nextLang, nextTheme) => {
    setState(nextState);
    setLang(nextLang);
    setTheme(nextTheme);
  };
  useEffect(() => {
    void i18n.changeLanguage(lang);
    document.documentElement.lang = lang;
  }, [lang]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "escuro");
  }, [theme]);
  const working = state.startsWith("working");
  const messageTimes = working
    ? { ...times, a4: new Date(Date.now() - 8_000).toISOString() }
    : times;
  return (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <ChatTranscript
        agent={{ id: "agent-marta", name: "Marta" }}
        busy={working}
        messageTimes={messageTimes}
        messages={messages(state, lang)}
        restoring={false}
        threadId="thread-649"
        {...(working
          ? {
              work: {
                agent: { id: "agent-marta", name: "Marta" },
                step: {
                  label: WORDS[lang].live,
                  labelIsKey: false,
                  actions: 7,
                  kind: "tool" as const,
                },
                startedAt: startedAt.current,
                hops: [],
              },
            }
          : {})}
      />
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider runtimeUrl="/api/runtime">
        <TooltipProvider>
          <Conversation />
        </TooltipProvider>
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
}
