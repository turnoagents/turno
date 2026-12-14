import { expect, test } from "bun:test";
import { searchableMessages } from "../src/persistence/local-intelligence";
import {
  QUOTE_END,
  QUOTE_MARK,
  splitQuote,
  withoutQuote,
  withQuote,
} from "@openbot/shared/quote";

/**
 * The quote, and every reader of a person's text (#474 review).
 *
 * THE BUG THIS EXISTS FOR. The quote has to travel inside the message — a turn's text is the only
 * thing the model is given — and the first version cut it back out in the bubble only. Everything
 * else that printed a message's words printed the tag too: the roster's preview, the search index,
 * the rail beside the conversation, the automatic title. A person's list said a conversation began
 * with `[In reply to: "…"]` in English, on a Portuguese screen.
 *
 * So these tests hold the shared cutter and the server's reader that must go through it: the search
 * index (`searchableMessages`), and the round trip itself. The preview and the title are the server's
 * `previewOf`/`openingOf`, which call the same `withoutQuote`; they are not exported, so they are held
 * through the route in `channel-quote-route-474.test.ts`. The rail beside the conversation lives in
 * the app and is held by `app/tests/quote-474.test.ts`: a server test must not import the app, whose
 * `@/` paths the server's type project cannot resolve.
 */

const sent = withQuote("E o de abril?", "Oi! Sou o modelo falso do e2e.");

test("the quote travels for the model and comes back out for a person", () => {
  expect(sent).toContain('In reply to: "Oi! Sou o modelo falso do e2e."');
  expect(sent).toContain("E o de abril?");
  expect(withoutQuote(sent)).toBe("E o de abril?");
  expect(splitQuote(sent)).toEqual({
    quoted: "Oi! Sou o modelo falso do e2e.",
    text: "E o de abril?",
  });
});

test("a message with no quote is itself, whole", () => {
  const plain = "Quanto ficou o relatório de março?";
  expect(splitQuote(plain)).toEqual({ text: plain });
  expect(withoutQuote(plain)).toBe(plain);
  expect(withQuote(plain, undefined)).toBe(plain);
});

test("the search index holds what was said, not the tag written for the model", () => {
  const messages = searchableMessages(
    [
      { id: "m1", role: "user", content: sent },
      { id: "m2", role: "assistant", content: "Foi 12 mil." },
    ],
    Date.now(),
  );
  const person = messages.find((one) => one.messageId === "m1");
  expect(person?.text).toBe("E o de abril?");
  // The quoted words are the OTHER message's, and indexing them here made a search for them find
  // the answer instead of the message that said it.
  expect(person?.text).not.toContain("modelo falso");
  expect(person?.text).not.toContain("In reply to");
});

test("the search index cuts a quote out of content given as text parts, too", () => {
  const messages = searchableMessages(
    [
      {
        id: "m1",
        role: "user",
        content: [{ type: "text", text: sent }],
      },
    ],
    Date.now(),
  );
  expect(messages[0]?.text).toBe("E o de abril?");
});

test("the markers are invisible characters, so a renderer that missed one prints no word", () => {
  expect(QUOTE_MARK.startsWith("\u200b")).toBe(true);
  expect(QUOTE_END.startsWith("\u200b")).toBe(true);
  // One marker with no closing one is not a quote: the message is left exactly as it is, rather than
  // having the second half cut away.
  const broken = `${QUOTE_MARK}[In reply to: "x"]\n\nsem fecho`;
  expect(splitQuote(broken)).toEqual({ text: broken });
});
