import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChannelChat } from "@/components/channels/channel-chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";
import type { AgentChannel } from "@/lib/channels/queries";
import { TurnoChatProvider } from "@/lib/turno-chat";
import { queryClient } from "@/query-client";

/**
 * One conversation, as `routes/_authed/_app/channel/$channelId.tsx` draws its body, for
 * `long-turn-reopen.test.tsx` to bundle and load in a real browser. The URL picks the conversation:
 * `/channel/long-turn` or `/channel/short-turn`. The HTTP server and the gateway that replay the
 * threads are the test's.
 */
void i18n.changeLanguage("en");

const LONG_THREAD = "long-turn-thread";
const SHORT_THREAD = "short-turn-thread";
const long = location.pathname.includes("long-turn");
const channel: AgentChannel = {
  id: long ? "long-turn" : "short-turn",
  name: long ? "Meetings Bot" : "Notes Bot",
  agentIds: [long ? "meetings-bot" : "notes-bot"],
  threadId: long ? LONG_THREAD : SHORT_THREAD,
  active: true,
  lastMessageAt: "2026-12-01T10:00:00.000Z",
};

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TurnoChatProvider runtimeUrl="/api/runtime">
        <TooltipProvider>
          <div className="flex h-svh min-h-0 flex-col bg-background text-foreground">
            <ChannelChat
              channel={channel}
              key={channel.id}
              runtimeAgentId={channel.agentIds[0] ?? ""}
            />
          </div>
        </TooltipProvider>
      </TurnoChatProvider>
    </QueryClientProvider>,
  );
}
