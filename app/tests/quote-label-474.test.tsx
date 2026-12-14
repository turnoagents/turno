import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import i18n from "@/i18n";
import { withQuote } from "@/lib/channels/quote";
import { TurnoChatProvider } from "@/lib/turno-chat";
import { settleReactWork } from "./settle-react-work";

/**
 * The label over a quoted reply says a whole thing, in a size a person reads (#474 review v5, point 4).
 *
 * THE BUG: "Replying to" was the start of a sentence with no name after it, set in capitals at 10 px
 * and faded to 80%, so it read as half a phrase and was hard to read besides. The quote carries what
 * was said and not who said it, so nothing is added to the data: the label becomes the whole phrase
 * "Replying to a message" and takes the size and colour of the sentence under it.
 *
 * Measured on the class list the transcript draws, since the screen's own styles are not computed
 * here: the size and colour are the design system's own utilities, and capitals, tracking, a pixel
 * size and an opacity are all absent. The measured pixels, on the mounted app at 1440 and 390 in both
 * themes, are in the delivery's captures.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const QUOTED = "O fechamento de abril ficou em R$ 12,4 mil";

/** A person's reply that quotes an answer, drawn the way the conversation draws it. */
function conversation() {
  const messages: Message[] = [
    { id: "a1", role: "assistant", content: QUOTED },
    { id: "u1", role: "user", content: withQuote("E o de maio?", QUOTED) },
  ];
  return (
    <TurnoChatProvider>
      <ChatTranscript messages={messages} restoring={false} />
    </TurnoChatProvider>
  );
}

/** The label: the element that says what the quote is, found by its words and not by where it sits. */
function labelIn(container: HTMLElement, words: string) {
  const found = [...container.querySelectorAll("span")].filter(
    (element) => element.textContent === words,
  );
  expect(found).toHaveLength(1);
  return found[0] as HTMLElement;
}

test("the label is a whole phrase at the size and colour of the quote under it, with no capitals and no fade", () => {
  const view = render(conversation());
  const label = labelIn(view.container, "Replying to a message");
  const classes = label.className.split(/\s+/);

  expect(classes).toContain("text-xs");
  expect(classes).toContain("text-muted-foreground");
  // None of what made it hard to read: capitals, letter-spacing, a pixel size, a fade.
  expect(
    classes.filter((name) => /uppercase|tracking|\[\d+px\]|\/\d+$/.test(name)),
  ).toEqual([]);

  // The quoted words under it are the data, untouched, in the same size and colour.
  const quote = view.getByText(QUOTED, { selector: "span.truncate" });
  expect(quote.className).toContain("text-xs");
  expect(quote.className).toContain("text-muted-foreground");
});

test("the label is translated, and the old half phrase is gone", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = render(conversation());
  expect(labelIn(view.container, "Em resposta a uma mensagem")).not.toBeNull();
  expect(view.container.textContent).not.toContain("Respondendo a");
  expect(view.container.textContent).not.toContain("Replying to");
});
