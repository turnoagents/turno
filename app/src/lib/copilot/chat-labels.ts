import type { TFunction } from "i18next";

/**
 * The packaged chat's own words, in the app's language (#472).
 *
 * CopilotKit draws the composer and its toolbar with English defaults (`Type a message...`,
 * `AI can make mistakes...`, `Send message`); the screen passes this map so a Portuguese app has no
 * English left on the Computer screen. Only the labels this chat can draw are here — the rest of the
 * package's strings (modal, threads, inspector) belong to surfaces this app does not mount.
 */
export function computerChatLabels(t: TFunction) {
  return {
    assistantMessageToolbarCopyMessageLabel: t("Copy"),
    chatConnectingLabel: t("Loading conversation"),
    chatDisclaimerText: t(
      "AI can make mistakes. Please verify important information.",
    ),
    chatInputPlaceholder: t("Type a message..."),
    chatInputToolbarAddButtonLabel: t("Add attachments"),
    chatInputToolbarSendButtonLabel: t("Send message"),
    chatInputToolbarStopButtonLabel: t("Stop"),
    chatScrollToBottomLabel: t("Scroll to bottom"),
    reasoningMessageThinkingLabel: t("Thinking…"),
    userMessageToolbarCopyMessageLabel: t("Copy"),
  };
}
