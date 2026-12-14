import { afterAll, beforeAll, expect, test } from "bun:test";
import i18n from "@/i18n";
import { localizeAgent, localizeChannel } from "@/lib/agents/localize";
import type { AgentProfile } from "@/lib/agents/queries";

const original = i18n.language;

const starter = (overrides: Partial<AgentProfile> = {}): AgentProfile =>
  ({
    id: "personal-assistant",
    name: "Personal Assistant",
    title: "Everyday life. Powered by Turno.",
    roleDescription:
      "Help with email, your calendar, research, planning and everyday errands.",
    avatarSeed: "personal-assistant",
    visibility: "private",
    endpoint: null,
    builtIn: true,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    systemOwned: true,
    canManage: false,
    mine: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    ...overrides,
  }) as AgentProfile;

beforeAll(async () => {
  await i18n.changeLanguage("pt-BR");
});
afterAll(async () => {
  await i18n.changeLanguage(original);
});

test("the old starter copy is Portuguese in pt-BR", () => {
  const agent = localizeAgent(starter());
  expect(agent.name).toBe("Assistente pessoal");
  expect(agent.title).toBe("Dia a dia. Com Turno.");
  expect(agent.roleDescription).toBe(
    "Ajuda com e-mail, agenda, pesquisa, planejamento e tarefas do dia a dia.",
  );
});

test("the English copy stays English in en", async () => {
  await i18n.changeLanguage("en");
  const agent = localizeAgent(starter());
  expect(agent.name).toBe("Personal Assistant");
  expect(agent.title).toBe("Everyday life. Powered by Turno.");
  expect(agent.roleDescription).toContain("Help with email");
  await i18n.changeLanguage("pt-BR");
});

test("the current package's Portuguese title is English in en and untouched in pt", async () => {
  await i18n.changeLanguage("pt-BR");
  expect(localizeAgent(starter({ title: "Roda no próprio Turno" })).title).toBe(
    "Roda no próprio Turno",
  );
  await i18n.changeLanguage("en");
  expect(localizeAgent(starter({ title: "Roda no próprio Turno" })).title).toBe(
    "Powered by Turno",
  );
  await i18n.changeLanguage("pt-BR");
});

test("a text the person changed is left alone", () => {
  const own = localizeAgent(
    starter({
      name: "My helper",
      title: "Runs my day",
      roleDescription: "Mine.",
    }),
  );
  expect(own.name).toBe("My helper");
  expect(own.title).toBe("Runs my day");
  expect(own.roleDescription).toBe("Mine.");
});

test("another agent is never rewritten", () => {
  const other = localizeAgent(
    starter({ id: "other", guide: false, name: "Personal Assistant" }),
  );
  expect(other.name).toBe("Personal Assistant");
});

test("the starter's old channel name follows the language", async () => {
  const channel = {
    name: "Personal Assistant",
    agentIds: ["personal-assistant"],
  };
  expect(localizeChannel(channel).name).toBe("Assistente pessoal");
  await i18n.changeLanguage("en");
  expect(localizeChannel(channel).name).toBe("Personal Assistant");
  await i18n.changeLanguage("pt-BR");
});

test("the demo package's Portuguese subtitle is English in en (#376, D15)", async () => {
  await i18n.changeLanguage("pt-BR");
  expect(localizeAgent(starter({ title: "Trabalho do dia a dia" })).title).toBe(
    "Trabalho do dia a dia",
  );
  await i18n.changeLanguage("en");
  expect(localizeAgent(starter({ title: "Trabalho do dia a dia" })).title).toBe(
    "Everyday work",
  );
  await i18n.changeLanguage("pt-BR");
});

test("a first-run agent's area title follows the screen, in both directions (#545)", async () => {
  /*
   * The wizard stores `title: area.label` at creation. An agent made while the app spoke English
   * kept "Research and reading" in a Portuguese sidebar; one made in Portuguese kept "Pesquisa e
   * leitura" in English. The title is read back through the catalogue, never rewritten in the row.
   */
  const madeInEnglish = starter({
    id: "novo-agente",
    guide: false,
    name: "Pesquisa",
    title: "Research and reading",
  });
  await i18n.changeLanguage("pt-BR");
  expect(localizeAgent(madeInEnglish).title).toBe("Pesquisa e leitura");
  await i18n.changeLanguage("en");
  expect(localizeAgent(madeInEnglish).title).toBe("Research and reading");

  const madeInPortuguese = starter({
    id: "outro-agente",
    guide: false,
    name: "Turma",
    title: "E-mails e mensagens",
  });
  expect(localizeAgent(madeInPortuguese).title).toBe("Emails and messages");
  await i18n.changeLanguage("pt-BR");
  expect(localizeAgent(madeInPortuguese).title).toBe("E-mails e mensagens");
});

test("the demo package's subtitle follows the screen in both directions (#545)", async () => {
  const inEnglish = starter({
    id: "assistente",
    guide: false,
    title: "Everyday work",
  });
  await i18n.changeLanguage("pt-BR");
  expect(localizeAgent(inEnglish).title).toBe("Trabalho do dia a dia");
  await i18n.changeLanguage("en");
  expect(localizeAgent(inEnglish).title).toBe("Everyday work");

  const inPortuguese = starter({
    id: "assistente",
    guide: false,
    title: "Trabalho do dia a dia",
  });
  await i18n.changeLanguage("en");
  expect(localizeAgent(inPortuguese).title).toBe("Everyday work");
  await i18n.changeLanguage("pt-BR");
  expect(localizeAgent(inPortuguese).title).toBe("Trabalho do dia a dia");
});

test("a title the person wrote is still left alone (#545)", () => {
  const custom = starter({
    id: "novo-agente",
    guide: false,
    name: "Turma",
    title: "Revisão de despesas",
  });
  expect(localizeAgent(custom).title).toBe("Revisão de despesas");
});
