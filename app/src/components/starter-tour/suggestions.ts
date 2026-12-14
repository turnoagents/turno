import type { TurnoChatSuggestionViewProps } from "@/lib/turno-chat";

type StarterSuggestion = TurnoChatSuggestionViewProps["suggestions"][number];

/** Draws editable controls, so it needs generated interfaces switched on for this installation. */
export const INTERACTIVE_STARTER: StarterSuggestion = {
  title: "Build a simple budget",
  message:
    "Build an interactive budget in this conversation with empty fields for me to fill in. Let me edit each amount and see the total update immediately. Don't use live prices.",
  isLoading: false,
};

/**
 * A tour of what a Bot does best: search with a chart, its own computer, a connected app, and an
 * interface it draws. Starter requests are ordinary user messages, never Bot instructions or
 * generated suggestions.
 */
export const STARTER_SUGGESTIONS: TurnoChatSuggestionViewProps["suggestions"] =
  [
    {
      title: "Search and compare",
      message:
        "Use web search to find recent information about a topic I give you. Show a bar chart of the main results and list each one with its source.",
      isLoading: false,
    },
    {
      title: "Browse a website",
      message:
        "Use your browser to open a website I give you, read the information on the page, and list the steps I need. Don't sign in or change anything.",
      isLoading: false,
    },
    {
      title: "Review my inbox",
      message:
        "Use a connected email app to find the messages from the past day that need my attention. Tell me why each one matters, and don't mark anything as read or change anything.",
      isLoading: false,
    },
    INTERACTIVE_STARTER,
  ];

export type StarterTourState = {
  starterTourChannelId?: string;
};

/** Before a conversation exists, offer the unclaimed tour. Afterwards, only its saved conversation. */
export function showStarterTour(
  state: StarterTourState,
  channelId?: string,
): boolean {
  return channelId
    ? state.starterTourChannelId === channelId
    : state.starterTourChannelId === undefined;
}
