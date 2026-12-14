import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { connectorMarkId } from "@/lib/connectors/marks";

/**
 * The Microsoft 365 card (#144): the vendor's own mark, and every line it shows in pt-BR. The
 * catalogue's strings are English keys; the card draws the ones in `pt-BR.json`. A key that is
 * missing there falls back to English, which is why this is checked rather than assumed.
 */

const strings = JSON.parse(
  readFileSync(
    new URL("../src/i18n/locales/pt-BR.json", import.meta.url),
    "utf-8",
  ),
) as Record<string, string>;

const SUMMARY =
  "Email, calendar, OneDrive, Teams, SharePoint and company profiles.";
const DESCRIPTION =
  "Reads and acts on the company's Microsoft 365 data — email, calendar, files in OneDrive and SharePoint, Teams chats, and people in the directory — with the permissions of the person signed in. Requires the company's Microsoft 365 administrator to approve access.";

test("the Microsoft 365 connector resolves to its own mark", () => {
  expect(connectorMarkId("microsoft-365")).toBe("microsoft-365");
});

test("the mark is the vendor's artwork, with a title for the linter", () => {
  const svg = readFileSync(
    new URL("../../shared/marks/microsoft-365.svg", import.meta.url),
    "utf-8",
  );
  expect(svg.startsWith("<svg")).toBe(true);
  expect(svg).toContain("<title>Microsoft 365");
  expect(svg).toContain("viewBox");
});

test("the card's summary and description are written in pt-BR", () => {
  expect(strings[SUMMARY]).toBe(
    "E-mail, agenda, OneDrive, Teams, SharePoint e perfis da empresa.",
  );
  expect(strings[DESCRIPTION]).toContain("dados do Microsoft 365 da empresa");
  expect(strings[DESCRIPTION]).toContain(
    "Requer que o administrador do Microsoft 365 da empresa aprove o acesso.",
  );
});

test("the licence is not mentioned: only the administrator's approval", () => {
  expect(strings[DESCRIPTION]).not.toMatch(/licen[çc]a|pre[çc]o|copilot|e7/i);
});

test("the example prompts and the category are translated", () => {
  expect(strings["Which emails from today need an answer?"]).toBe(
    "Quais e-mails de hoje precisam de resposta?",
  );
  expect(strings["Do I have a free hour tomorrow afternoon?"]).toBe(
    "Tenho uma hora livre amanhã à tarde?",
  );
  expect(strings["What was decided in the project channel yesterday?"]).toBe(
    "O que foi decidido ontem no canal do projeto?",
  );
  expect(strings.Productivity).toBe("Produtividade");
});
