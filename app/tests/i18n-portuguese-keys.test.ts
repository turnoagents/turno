import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The interface is written in English and translated by `pt-BR.json`. A KEY written in Portuguese
 * is never translated: with the app in English, `t()` returns the key itself, and the person reads
 * Portuguese. #254 found the account screens that way ("O Claude ainda não está pronto…").
 *
 * The detector is a list of Portuguese-only words and the accents, not a language guess: guessing
 * would fail on "Claude", "xAI", "Grok" or a person's name. A key that legitimately carries a
 * Portuguese proper noun goes in EXCEPTIONS, with the reason beside it.
 */

const translations = JSON.parse(
  readFileSync(join(import.meta.dir, "../src/i18n/locales/pt-BR.json"), "utf8"),
) as Record<string, string>;

/** Letters that only Portuguese (among the app's two languages) uses. */
const ACCENT = /[áàâãéêíóôõúüçÁÀÂÃÉÊÍÓÔÕÚÜÇ]/;

/**
 * Portuguese words that are not English: function words, inflections and the nouns the screens
 * use. Deliberately not a full dictionary — "pasta", "antes" and "remover" are English too and are
 * left out so the test cannot fail on a legitimate English key.
 */
const PORTUGUESE =
  /\b(não|você|seu|sua|seus|suas|uma|ainda|conta|contas|tentar|autorize|autorizar|nenhuma|nenhum|pronto|pronta|horário|revisão|habilidade|desfazer|página|aqui|também|depois|agora|nunca|sempre|está|estão|são|foi|será|têm|dele|dela|deles|delas|cancelar|enviar|nome|uso|desta|deste|esta|este|isso|oculto|quando|separados|vírgula|espaço|reações|ferramenta|arquivo|código|subtarefa|buscou|leu|usou|listou|executou|conectada|conectado|duplicada|em|de|ou|eventos|canais|todos|qualquer|mensagens|autenticados|pessoas|grupos|grupo|adicionar|atualizar|remover|abrindo|confirmando|para|navegou|lendo|pessoal)\b/i;

/** Keys that are legitimately Portuguese because they are a name, not prose. */
const EXCEPTIONS = new Set<string>([
  // None today. Add the key here when a screen names a Portuguese place or person, and say why.
]);

test("no key is written in Portuguese", () => {
  const offenders = Object.keys(translations).filter(
    (key) => !EXCEPTIONS.has(key) && (ACCENT.test(key) || PORTUGUESE.test(key)),
  );
  expect(offenders).toEqual([]);
});

test("the detector recognises a Portuguese sentence and leaves English alone", () => {
  expect(PORTUGUESE.test("Nenhuma conta do Grok ainda.")).toBe(true);
  expect(ACCENT.test("O Claude ainda não está pronto neste Turno.")).toBe(true);
  expect(PORTUGUESE.test("Used a tool")).toBe(false);
  expect(ACCENT.test("Authorize Turno on the Claude page.")).toBe(false);
});
