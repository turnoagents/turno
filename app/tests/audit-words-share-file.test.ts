import { expect, test } from "bun:test";
import { auditActionWords } from "@openbot/shared/audit-words";
import i18n from "@/i18n";

/**
 * #606: share_file had no entry in the Activity's action table, so the row fell through to the
 * humanised tool name and read "Share file" in the Portuguese UI. It is an action with its own
 * words now, and the catalogue translates them.
 */
test("share_file reads as an action, in both languages", async () => {
  const words = auditActionWords("share_file");
  expect(words).toBe("Share a file");
  expect(auditActionWords("openbot/share_file")).toBe("Share a file");
  expect(i18n.t(words)).toBe("Share a file");
  await i18n.changeLanguage("pt-BR");
  try {
    expect(i18n.t(words)).toBe("Compartilhar um arquivo");
  } finally {
    await i18n.changeLanguage("en");
  }
});
