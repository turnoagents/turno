import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { RenameConversationDialog } from "@/components/channels/rename-conversation-dialog";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("pt-BR");
});
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

test("the existing rename dialog speaks Portuguese", () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RenameConversationDialog
        channelId="channel-1"
        onOpenChange={() => {}}
        open
        title="Leads"
      />
    </QueryClientProvider>,
  );
  expect(view.getByText("Renomear conversa")).toBeTruthy();
  expect(view.getByText("Nome")).toBeTruthy();
  expect(view.getByPlaceholderText("Nova conversa")).toBeTruthy();
  expect(view.getByText("Cancelar")).toBeTruthy();
  expect(view.getByText("Salvar")).toBeTruthy();
});
