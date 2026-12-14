import { expect, test } from "bun:test";
import i18n from "@/i18n";
import {
  CLAUDE_REASON_CODES,
  reasonNeedsReconnect,
  reasonText,
} from "@/lib/accounts/claude-reasons";

test("every code the server can send has a sentence, in English and in Portuguese (#467)", async () => {
  for (const language of ["en", "pt-BR"] as const) {
    await i18n.changeLanguage(language);
    const t = i18n.t.bind(i18n);
    const sentences = CLAUDE_REASON_CODES.map((code) => reasonText(t, code));
    for (const sentence of sentences) {
      expect(sentence).toBeTruthy();
      // A code is never printed as if it were a message.
      expect(sentence).not.toMatch(/^[a-z0-9_]+$/);
    }
    expect(new Set(sentences).size).toBe(CLAUDE_REASON_CODES.length);
    if (language === "en") {
      // An English screen never gets a Portuguese sentence.
      for (const sentence of sentences)
        expect(sentence).not.toMatch(/[ãõç]|Reconectar|conta/);
    } else {
      expect(reasonText(t, "credentials_empty")).toContain("Use Reconectar");
    }
  }
  await i18n.changeLanguage("en");
});

test("only the three login codes ask for Reconnect; reading problems say try again (#467)", () => {
  expect(reasonNeedsReconnect("not_signed_in")).toBe(true);
  expect(reasonNeedsReconnect("credentials_empty")).toBe(true);
  expect(reasonNeedsReconnect("token_refused")).toBe(true);
  for (const code of ["read_timeout", "read_failed", "not_read_yet", null])
    expect(reasonNeedsReconnect(code)).toBe(false);
  const t = i18n.t.bind(i18n);
  for (const code of ["read_timeout", "read_failed", "not_read_yet"])
    expect(reasonText(t, code)).not.toMatch(/Reconnect/);
});

test("a code this screen does not know says the general sentence, and plain text is kept (#467)", () => {
  const t = i18n.t.bind(i18n);
  expect(reasonText(t, "some_new_code")).toBe(
    "Couldn't read this account's usage. Try again.",
  );
  expect(reasonText(t, "Renews on Friday.")).toBe("Renews on Friday.");
  expect(reasonText(t, null)).toBeNull();
  expect(reasonText(t, "  ")).toBeNull();
});
