import { afterAll, beforeAll, expect, test } from "bun:test";
import { screenPickedFiles } from "@/components/channels/composer/picked-files";
import { reportedRefusal } from "@/components/channels/composer/rejected-files";
import i18n from "@/i18n";

/**
 * A refused file is refused in Portuguese (#228).
 *
 * Both paths used to speak English: the composer's own screening ("'x.pdf' isn't a file type you can
 * attach.") and the server's sentence for a file the browser could not name. On a pt-BR screen that
 * read as a defect. The sentence now names the file and says what IS accepted.
 */

beforeAll(async () => {
  await i18n.changeLanguage("pt-BR");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
});

test("a ZIP picked in the composer is refused in Portuguese, naming the file", () => {
  /*
   * PDF stopped being refused when a conversation learned to take documents and code (#233,
   * d59988f19). A ZIP is still outside every accepted kind, so it keeps this screen on the
   * refusal path the test exists for.
   */
  const zip = new File(["PK"], "pacote.zip", { type: "application/zip" });
  const { rejected, accepted } = screenPickedFiles([zip], {
    alreadyStaged: 0,
  });
  expect(accepted).toHaveLength(0);
  expect(rejected[0]?.reason).toBe(
    "Não dá para anexar pacote.zip. Anexe imagens ou arquivos de texto.",
  );
});

test("the server's type refusal is said in Portuguese too; other refusals are kept", () => {
  expect(
    reportedRefusal(
      "pacote.bin",
      "'pacote.bin' isn't a file type Turno can read (application/octet-stream).",
    ),
  ).toBe("Não dá para anexar pacote.bin. Anexe imagens ou arquivos de texto.");
  const size = "That upload is larger than the 8MB limit.";
  expect(reportedRefusal("foto.png", size)).toBe(size);
});
