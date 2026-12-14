import type { Message } from "@ag-ui/core";
import { IconX } from "@tabler/icons-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { HostFilePreview } from "@/components/files/host-file-preview";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { hostAccessKeys } from "@/lib/computers/host-access";
import type { HostFileTarget } from "@/lib/files/host-file";
import { TurnoChatProvider } from "@/lib/turno-chat";

/**
 * #664 — the block's file link and the person's preview, as a page for the screenshot script.
 *
 * The conversation and the panel are the real components; only the server is a fixture: the host
 * access status is put in the query cache and `/api/host-access/preview` is answered by state. The
 * Mac side is faked as Tauri so the "Open in default app"/"Show in Finder" menu can be captured.
 */
type State = "read" | "edit" | "write" | "outside" | "deleted";
type Lang = "pt-BR" | "en";
type Theme = "claro" | "escuro";
type Page = Window & {
  __set: (state: State, lang: Lang, theme: Theme) => void;
};
const page = window as unknown as Page;

let current: State = "read";

const WORDS = {
  "pt-BR": {
    user: "Corrija o anexo que some depois do share_file.",
    step: "Corrigindo o arquivo",
    answer: "Pronto. O arquivo foi corrigido.",
    path: "src/app.ts",
    editPath: "channel-history.ts",
    writePath: "share-file.test.tsx",
    outsidePath: "/Users/ana/Desktop/segredo.ts",
    deletedPath: "src/gone.ts",
    oldText: "a\nb",
    newText: "a\nb\nc",
    content: "1\n2\n3",
    text: "um\ndois\ntrês\nquatro\ncinco",
    fileText:
      "clearPending();\nreadHistory();\nif (pending) {\n  keep();\n}\nreturn;\n}",
  },
  en: {
    user: "Fix the attachment that disappears after share_file.",
    step: "Fixing the file",
    answer: "Done. The file is fixed.",
    path: "src/app.ts",
    editPath: "channel-history.ts",
    writePath: "share-file.test.tsx",
    outsidePath: "/Users/ana/Desktop/secret.ts",
    deletedPath: "src/gone.ts",
    oldText: "a\nb",
    newText: "a\nb\nc",
    content: "1\n2\n3",
    text: "one\ntwo\nthree\nfour\nfive",
    fileText:
      "clearPending();\nreadHistory();\nif (pending) {\n  keep();\n}\nreturn;\n}",
  },
} as const;

function tool(
  state: State,
  lang: Lang,
): { name: string; args: Record<string, unknown> } {
  const words = WORDS[lang];
  if (state === "edit")
    return {
      name: "host_edit_file",
      args: {
        path: words.editPath,
        oldText: words.oldText,
        newText: words.newText,
      },
    };
  if (state === "write")
    return {
      name: "host_write_file",
      args: { path: words.writePath, content: words.content },
    };
  return {
    name: "host_read_file",
    args: {
      path:
        state === "outside"
          ? words.outsidePath
          : state === "deleted"
            ? words.deletedPath
            : words.path,
      ...(state === "read" ? { startLine: 2, lineCount: 3 } : {}),
    },
  };
}

function messages(state: State, lang: Lang): Message[] {
  const words = WORDS[lang];
  const { name, args } = tool(state, lang);
  return [
    { id: "u1", role: "user", content: words.user },
    {
      id: "a1",
      role: "assistant",
      content: words.step,
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    {
      id: "t1",
      role: "tool",
      toolCallId: "call-1",
      content: "ok",
    },
    { id: "a2", role: "assistant", content: words.answer },
  ];
}

function previewResponse(state: State, lang: Lang) {
  if (state === "deleted")
    return Response.json({ status: "not_found" }, { status: 404 });
  return Response.json({
    status: "ok",
    text:
      state === "read"
        ? WORDS[lang].text.split("\n").slice(1, 4).join("\n")
        : state === "edit"
          ? WORDS[lang].fileText
          : WORDS[lang].content,
    ...(state === "read" ? { startLine: 2, endLine: 4, totalLines: 5 } : {}),
    relativePath:
      state === "edit"
        ? WORDS[lang].editPath
        : state === "write"
          ? WORDS[lang].writePath
          : WORDS[lang].path,
  });
}

function makeQueryClient() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  client.setQueryData(hostAccessKeys.status(), {
    connected: true,
    desktop: true,
    grants: [
      {
        id: "grant-a",
        botId: "bot-a",
        actorId: "user-a",
        displayName: "site",
        root: "/Users/ana/Projetos/site",
      },
    ],
    pending: [],
  });
  return client;
}

const queryClient = makeQueryClient();
const originalFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.includes("/api/host-access/preview"))
      return previewResponse(current, i18n.language === "en" ? "en" : "pt-BR");
    return Response.json({ error: "not served" }, { status: 404 });
  },
  { preconnect: originalFetch.preconnect },
);

function Conversation() {
  const [state, setState] = useState<State>("read");
  const [lang, setLang] = useState<Lang>("pt-BR");
  const [theme, setTheme] = useState<Theme>("claro");
  const [selected, setSelected] = useState<HostFileTarget | null>(null);
  page.__set = (nextState, nextLang, nextTheme) => {
    current = nextState;
    setState(nextState);
    setLang(nextLang);
    setTheme(nextTheme);
    setSelected(null);
  };
  useEffect(() => {
    void i18n.changeLanguage(lang);
    document.documentElement.lang = lang;
  }, [lang]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "escuro");
  }, [theme]);

  // The Mac menu is only drawn inside Tauri; fake the shell so the capture can show it.
  if (typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window)) {
    (
      window as unknown as { __TAURI_INTERNALS__: unknown }
    ).__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async () => undefined,
    };
  }

  return (
    <div className="flex h-svh min-h-0 bg-background text-foreground">
      <QueryClientProvider client={queryClient}>
        <TurnoChatProvider runtimeUrl="/api/runtime">
          <TooltipProvider>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <ChatTranscript
                agent={{ id: "bot-a", name: "Marta" }}
                messages={messages(state, lang)}
                messageTimes={{
                  u1: "2026-12-02T10:00:00.000Z",
                  a1: "2026-12-02T10:00:04.000Z",
                  t1: "2026-12-02T10:00:05.000Z",
                  a2: "2026-12-02T10:04:00.000Z",
                }}
                onOpenHostFile={setSelected}
                restoring={false}
                threadId="thread-664"
              />
            </div>
            {selected ? (
              <aside className="relative z-20 flex w-[420px] shrink-0 flex-col border-l border-border bg-card max-md:absolute max-md:inset-0 max-md:w-full max-md:border-l-0">
                <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
                  <span className="mr-auto font-medium text-sm">
                    {i18n.t("Details")}
                  </span>
                  <Button
                    aria-label={i18n.t("Close")}
                    onClick={() => setSelected(null)}
                    size="icon-sm"
                    variant="ghost"
                  >
                    <IconX aria-hidden className="size-4" />
                  </Button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-4">
                  <HostFilePreview file={selected} />
                </div>
              </aside>
            ) : null}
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
