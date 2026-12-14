import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup } from "@testing-library/react";
import i18n from "@/i18n";
import { personOutcome } from "@/lib/brand";

/**
 * The reasons a computer step gives for not running, in the reader's language.
 *
 * A refused command's card says why it did not run, and that sentence is written on the server, in
 * English ("The Bot's computer isn't running."). It reached a Portuguese screen untranslated until
 * #463: the reason is drawn through `personOutcome`, which asks the catalogue for the sentence and
 * falls back to the English one, so a sentence in `pt-BR.json` is translated and anything else is
 * shown as the computer wrote it.
 *
 * THE FALLBACK IS THE POINT, and it is checked here: a reason the catalogue does not know must keep
 * coming through unchanged. Dropping it, or inventing a generic sentence, would hide the one thing
 * that tells a person what to do.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(() => GlobalRegistrator.unregister());

/** The reasons the computer's server writes, as they reach the screen. */
const REASONS: [english: string, portuguese: string][] = [
  [
    "The Bot's computer isn't running.",
    "O computador do agente não está rodando.",
  ],
  [
    "The Bot's computer didn't respond in time.",
    "O computador do agente não respondeu a tempo.",
  ],
  [
    "The Bot's computer sent back a file that couldn't be read.",
    "O computador do agente devolveu um arquivo que não pôde ser lido.",
  ],
  [
    "The computer is still starting. This call was not performed. Try it again in a moment.",
    "O computador ainda está iniciando. Esta chamada não foi executada. Tente de novo em instantes.",
  ],
  ["The computer is still starting.", "O computador ainda está iniciando."],
  ["The action was stopped.", "A ação foi interrompida."],
  [
    "That unanswered tool call is not saved in this conversation.",
    "Essa chamada de ferramenta sem resposta não está salva nesta conversa.",
  ],
  [
    "That computer tool is not available.",
    "Essa ferramenta do computador não está disponível.",
  ],
  [
    "The assistant's computer could not be reached.",
    "Não foi possível alcançar o computador do assistente.",
  ],
  ["That did not work.", "Isso não funcionou."],
  ["Stopped.", "Interrompido."],
];

test("a reason the computer gave is translated, and an unknown one is shown as it came", async () => {
  for (const [english, portuguese] of REASONS) {
    await i18n.changeLanguage("pt-BR");
    expect(personOutcome(english)).toBe(portuguese);
    await i18n.changeLanguage("en");
    // In English the sentence is the key itself, which is how the catalogue is written.
    expect(personOutcome(english)).toBe(english);
  }
  await i18n.changeLanguage("pt-BR");
  // A sentence nobody wrote a translation for: a boundary, or the computer speaking.
  expect(personOutcome("Permission denied")).toBe("Permission denied");
  expect(personOutcome("ls: cannot access 'missing'")).toBe(
    "ls: cannot access 'missing'",
  );
});
