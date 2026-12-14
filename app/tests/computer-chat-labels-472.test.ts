import { afterAll, expect, test } from "bun:test";
import i18n from "@/i18n";
import { computerChatLabels } from "@/lib/copilot/chat-labels";

/**
 * #472 — the Computer screen's packaged chat has no English left in Portuguese.
 *
 * CopilotKit's defaults are English; the screen passes this map. The test reads the same map the
 * component reads, in both languages, and pins the five sentences the brief named.
 */

afterAll(async () => {
  // Back to the suite's language: bun walks every file in one process.
  await i18n.changeLanguage("en");
});

test("pt-BR: the chat labels are Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  const labels = computerChatLabels(i18n.t);
  expect(labels.chatInputPlaceholder).toBe("Digite uma mensagem...");
  expect(labels.chatDisclaimerText).toBe(
    "A IA pode cometer erros. Confira as informações importantes.",
  );
  expect(labels.chatInputToolbarAddButtonLabel).toBe("Adicionar anexos");
  expect(labels.chatScrollToBottomLabel).toBe("Ir para o fim");
  expect(labels.chatConnectingLabel).toBe("Carregando conversa");
  for (const value of Object.values(labels)) {
    expect(value).not.toMatch(
      /Type a message|AI can make mistakes|Add attachments|Scroll to bottom|Loading conversation/,
    );
  }
});

test("en: the chat labels are the package's English", async () => {
  await i18n.changeLanguage("en");
  const labels = computerChatLabels(i18n.t);
  expect(labels.chatInputPlaceholder).toBe("Type a message...");
  expect(labels.chatDisclaimerText).toBe(
    "AI can make mistakes. Please verify important information.",
  );
  expect(labels.chatInputToolbarAddButtonLabel).toBe("Add attachments");
  expect(labels.chatScrollToBottomLabel).toBe("Scroll to bottom");
  expect(labels.chatConnectingLabel).toBe("Loading conversation");
});
