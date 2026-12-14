import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * A conversation already longer than the window, as a page of its own for transcript-room.test.tsx
 * to bundle and load in Chromium. It opens with its history, as a channel does once history is in.
 * The test then plays the part of the channel while a turn runs: `window.__say(turn, busy)` puts the
 * turn's messages after the history, the person's message first and then the Bot's reply as it
 * arrives, with `busy` true until the turn is over.
 *
 * `?theme=dark` draws it in the dark theme.
 */
type Page = Window & {
  __say: (turn: Message[], busy: boolean) => void;
};
const page = window as unknown as Page;

if (new URLSearchParams(location.search).get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

const ANSWER =
  "Foi isto que mudou nos números do trimestre desde a semana passada. As assinaturas subiram na segunda metade, o cancelamento ficou estável e a receita de expansão dobrou com duas renovações grandes. A distância até o plano está agora quase toda no segmento empresarial, onde três negócios escorregaram para o próximo trimestre.";
const HISTORY: Message[] = [1, 2, 3, 4].flatMap((turn) => [
  {
    id: `u${turn}`,
    role: "user" as const,
    content: `Pergunta número ${turn} sobre os números`,
  },
  { id: `a${turn}`, role: "assistant" as const, content: ANSWER },
]);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function Conversation() {
  const [said, setSaid] = useState<{ turn: Message[]; busy: boolean }>({
    turn: [],
    busy: false,
  });
  page.__say = (turn, busy) => setSaid({ turn, busy });
  return (
    <ChatTranscript
      busy={said.busy}
      messages={[...HISTORY, ...said.turn]}
      restoring={false}
    />
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/runtime">
        <TooltipProvider>
          <div className="flex h-svh flex-col bg-background text-foreground">
            <Conversation />
          </div>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
