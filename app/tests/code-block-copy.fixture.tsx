import type { Message } from "@ag-ui/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";
import { TurnoChatProvider } from "@/lib/turno-chat";

/**
 * Code blocks of every shape a person meets, as a page of its own for the layout check: with a
 * language and without one, a short line and a long one that scrolls sideways, a terminal answer and
 * a command card.
 */
const SHORT = [
  "```python",
  "def greet(name):",
  '    return f"Hello, {name}!"',
  "```",
].join("\n");
const NO_LANGUAGE = [
  "```",
  "$ ls -la ~/reports",
  "total 24",
  "-rw-r--r--  1 ana  staff  1204 23 nov 09:14 april.csv",
  "-rw-r--r--  1 ana  staff   987 23 nov 09:14 march.csv",
  "```",
].join("\n");
const LONG = [
  "```bash",
  'curl -sS -X POST https://api.example.com/v1/reports/quarterly/summary --header \'Authorization: Bearer $TOKEN\' --header \'Content-Type: application/json\' --data \'{"from":"2026-01-01","to":"2026-03-31","groupBy":"region","include":["revenue","churn","expansion"]}\'',
  "```",
].join("\n");

const messages: Message[] = [
  { id: "u1", role: "user", content: "Como ficou o script?" },
  {
    id: "a1",
    role: "assistant",
    content: `Com língua:\n\n${SHORT}\n\nSem língua, saída de terminal:\n\n${NO_LANGUAGE}\n\nUma linha longa, que rola para o lado:\n\n${LONG}`,
  },
];

/*
 * The theme is whatever the page was opened with: the test sets `class="dark"` and `color-scheme` on
 * the document, as the app does. A query parameter would leave the two disagreeing, and every dark
 * capture would be drawn light.
 */
const params = new URLSearchParams(location.search);
const dark =
  document.documentElement.classList.contains("dark") ||
  params.get("theme") === "dark";
document.documentElement.classList.toggle("dark", dark);
document.documentElement.style.colorScheme = dark ? "dark" : "light";
await i18n.changeLanguage(
  (params.get("lang") ?? document.documentElement.lang) === "en"
    ? "en"
    : "pt-BR",
);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      {/* The app's own provider turns the SDK inspector off (`provider.tsx`); this mirrors it. */}
      <TurnoChatProvider enableInspector={false} runtimeUrl="/api/runtime">
        <TooltipProvider>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              height: "100vh",
            }}
          >
            <ChatTranscript messages={messages} restoring={false} />
          </div>
        </TooltipProvider>
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
}
