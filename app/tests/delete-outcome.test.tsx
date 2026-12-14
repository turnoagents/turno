import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { ToolLine } from "@/components/channels/tool-line";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * The two things a delete tells a person, by edition, and a file step that did not happen.
 *
 * Ported from CopilotKit/OpenBot, #1563 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
 */

const originalFetch = globalThis.fetch;
let edition: "personal" | "team" = "team";

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://x").pathname;
    if (path === "/api/capabilities")
      return Response.json({
        edition,
        projects: false,
        knowledge: false,
        learning: "off",
      });
    return Response.json({});
  }) as typeof fetch;
});
afterEach(cleanup);
afterAll(async () => {
  globalThis.fetch = originalFetch;
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function draw() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <DeleteConversationDialog
        channelId="c1"
        onOpenChange={() => {}}
        open
        title="Kingfisher Back Colour"
      />
    </QueryClientProvider>,
  );
}

test("a team is told the conversation goes for everyone", async () => {
  edition = "team";
  const view = draw();
  expect(
    await view.findByText("It disappears for everyone in the conversation."),
  ).toBeTruthy();
});

test("Solo is not told about everybody, because there is nobody else", async () => {
  edition = "personal";
  const view = draw();
  expect(
    await view.findByText("It's deleted, with all its messages."),
  ).toBeTruthy();
  expect(
    view.queryByText("It disappears for everyone in the conversation."),
  ).toBeNull();
});

test("the question names the conversation by its own name", async () => {
  edition = "team";
  const view = draw();
  expect(
    await view.findByText("Delete “Kingfisher Back Colour”?"),
  ).toBeTruthy();
});

test("a file that was not saved is not said as saved", () => {
  const view = render(
    <ToolLine failed failedLabel="Didn't save a file" label="Saved a file" />,
  );
  expect(view.getByText("Didn't save a file")).toBeTruthy();
  expect(view.queryByText("Saved a file, didn't work")).toBeNull();
});
