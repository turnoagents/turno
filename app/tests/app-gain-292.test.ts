import { afterAll, beforeAll, expect, test } from "bun:test";
import i18n from "@/i18n";
import { appGainText } from "@/lib/plugins/app-gain";

/**
 * #292 — the sentence Browse apps shows for an app, in the language the page is reading.
 *
 * The catalogue's translated summary is preferred over the vendor's English blurb, and the vendor
 * description is still the last resort for an app the catalogue does not name.
 */

beforeAll(async () => {
  await i18n.changeLanguage("pt-BR");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
});

const gmail = {
  key: "gmail-mcp",
  title: "Gmail",
  summary: "Read your email.",
} as never;

test("the catalogue's Portuguese summary wins over the vendor's English description", () => {
  expect(
    appGainText({
      name: "Gmail",
      description: "Read and send email from Gmail.",
      catalogue: [gmail],
    }),
  ).toBe("Leia seus e-mails.");
});

test("a server summary is read when the app is already in the deployment", () => {
  expect(
    appGainText({
      id: "composio-gmail",
      name: "Gmail",
      description: "Read and send email from Gmail.",
      servers: [
        {
          id: "composio-gmail",
          summary: "Read your email.",
        } as never,
      ],
    }),
  ).toBe("Leia seus e-mails.");
});

test("an app the catalogue does not name keeps its own description", () => {
  expect(
    appGainText({
      name: "Small App",
      description: "A description only its vendor wrote.",
    }),
  ).toBe("A description only its vendor wrote.");
});

test("the sign-in line says the account, not a preposition plus the app name", () => {
  expect(
    i18n.t(
      "You sign in to {{title}} in your browser. OpenBot never sees your password.",
      { title: "Gmail" },
    ),
  ).toBe(
    "Você entra na sua conta Gmail pelo navegador. O Turno nunca vê sua senha.",
  );
});
