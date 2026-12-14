import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import i18n from "@/i18n";
import { localizePackageSkill } from "@/lib/skills/localize";

/*
 * #376 D15: the demo package ships one Portuguese skills.yaml. Its titles and summaries are stored
 * text, so an English screen listed them in Portuguese. Only the package's exact copy is
 * translated; a skill somebody edited keeps its words.
 */

const original = i18n.language;

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
afterEach(async () => {
  // Each test states its own language: i18n is a module singleton shared by the whole file.
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage(original);
});

const dataDashboards = {
  slug: "data-dashboards",
  title: "Dashboards de dados",
  summary:
    "Monta dashboards e páginas de dados para ver na conversa ou publicar.",
};

test("the package's skill is English when the screen is", async () => {
  await i18n.changeLanguage("en");
  const skill = localizePackageSkill(dataDashboards);
  expect(skill.title).toBe("Data dashboards");
  expect(skill.summary).toContain("Builds dashboards");
});

test("the same skill stays Portuguese in pt-BR", async () => {
  await i18n.changeLanguage("pt-BR");
  const skill = localizePackageSkill(dataDashboards);
  expect(skill.title).toBe("Dashboards de dados");
  expect(skill.summary).toBe(dataDashboards.summary);
});

test("a skill the person edited is left as written, in either language", async () => {
  const edited = { ...dataDashboards, summary: "Do jeito que eu escrevi." };
  expect(localizePackageSkill(edited).summary).toBe("Do jeito que eu escrevi.");
});

test("a skill that is not the package's is untouched", () => {
  const own = { slug: "minha", title: "Minha skill", summary: "Faz o meu." };
  expect(localizePackageSkill(own)).toEqual(own);
});

test("every package skill the catalogue knows has both copies", async () => {
  await i18n.changeLanguage("en");
  // The package's own pairs, title and summary together, exactly as skills.yaml writes them.
  const skills = [
    [
      "docx",
      "Documentos Word (.docx)",
      "Cria, lê, edita e revisa arquivos Word .docx.",
      "Word documents (.docx)",
    ],
    ["pdf", "PDF", "Cria, lê, mescla, preenche e faz OCR de PDFs.", "PDF"],
    [
      "xlsx",
      "Planilhas (.xlsx e CSV)",
      "Cria, lê e edita planilhas .xlsx e CSV.",
      "Spreadsheets (.xlsx and CSV)",
    ],
    [
      "github",
      "GitHub",
      "Trabalha com PRs, issues, revisões e repositórios pelo GitHub.",
      "GitHub",
    ],
    [
      "humanizer",
      "Texto com voz humana",
      "Tira vícios de texto de IA e dá voz humana sem inventar fatos.",
      "Human-sounding text",
    ],
    [
      "create-verification-skill",
      "Skill de verificação",
      "Cria uma skill de verificação para um app/projeto, com aprovação.",
      "Verification skill",
    ],
  ] as const;
  for (const [slug, ptTitle, ptSummary, en] of skills) {
    const localized = localizePackageSkill({
      slug,
      title: ptTitle as string,
      summary: ptSummary as string,
    });
    expect(localized.title, slug).toBe(en);
  }
});
