import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AgentProfileStore } from "../src/agents/profile-store";
import type { AgentProfile } from "../src/agents/profile-types";
import { createAgentRoutes } from "../src/agents/routes";
import {
  loadAgentTemplates,
  localizeTemplate,
  normalizeTemplateLocale,
} from "../src/agents/templates";
import type { AppVariables } from "../src/auth/guards";

const actor = { id: "user-1", email: "member@openbot.test", role: "user" };

const WITH_EN = `templates:
  - id: "financeiro"
    name: "Financeiro"
    title: "Finanças"
    role_description: "Acompanha contas."
    avatar_seed: "turno2:circle:bright:none:mint"
    system_prompt: "Você é o agente de Financeiro. Responda em português."
    apps: ["google-sheets", "gmail-mcp"]
    routine: "Toda segunda às 9h"
    sample:
      - app: "google-sheets"
        text: "Achou 3 contas vencidas"
      - text: "Separou valor e vencimento"
    en:
      name: "Finance"
      title: "Finance"
      role_description: "Tracks bills."
      routine: "Every Monday at 9am"
      system_prompt: "You are the Finance agent. Reply in the user's language."
      sample:
        - app: "google-sheets"
          text: "Found 3 overdue bills"
        - text: "Separated amount and due date"
  - id: "comercial"
    name: "Comercial"
    title: "Vendas"
    role_description: "Organiza propostas."
    avatar_seed: "turno2:circle:bright:none:violet"
    system_prompt: "Você é o agente Comercial."
    apps: []
    routine: "Dias úteis às 9h"
`;

async function directoryWith(contents: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "agent-templates-locale-"));
  await writeFile(join(directory, "agent-templates.yaml"), contents);
  return directory;
}

function profile(name: string, id = `agent-${name}`): AgentProfile {
  return {
    id,
    name,
    title: "",
    roleDescription: "",
    avatarSeed: "x",
    avatarImageUrl: null,
    visibility: "private",
    ownerUserId: actor.id,
    systemOwned: false,
    hidden: false,
    pinned: false,
    deletedAt: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
  } as AgentProfile;
}

async function appFor(directory: string, existing: string[] = []) {
  const created: { name: string; title: string; systemPrompt: string }[] = [];
  const store = {
    async list(_actor: unknown, hidden: boolean) {
      return hidden ? [] : existing.map((name) => profile(name));
    },
    async create(_actor: unknown, input: unknown) {
      created.push(input as never);
      return profile((input as { name: string }).name, "agent-new");
    },
  } as unknown as AgentProfileStore;
  const requireUser = (async (context, next) => {
    context.set("actor", actor as never);
    await next();
  }) as MiddlewareHandler<{ Variables: AppVariables }>;
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/agents",
    createAgentRoutes(
      store,
      requireUser,
      false,
      undefined,
      new Set(),
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      { available: false },
      undefined,
      false,
      undefined,
      { directory },
    ),
  );
  return { app, created };
}

describe("agent templates in two languages", () => {
  test("anything English is `en`, everything else is `pt-BR`", () => {
    expect(normalizeTemplateLocale("en")).toBe("en");
    expect(normalizeTemplateLocale("en-US")).toBe("en");
    expect(normalizeTemplateLocale("EN_gb")).toBe("en");
    expect(normalizeTemplateLocale("pt-BR")).toBe("pt-BR");
    expect(normalizeTemplateLocale("pt")).toBe("pt-BR");
    expect(normalizeTemplateLocale("fr")).toBe("pt-BR");
    expect(normalizeTemplateLocale("english")).toBe("pt-BR");
    expect(normalizeTemplateLocale(undefined)).toBe("pt-BR");
  });

  test("the loader keeps a valid `en` block and localizeTemplate applies it", async () => {
    const [finance] = await loadAgentTemplates(await directoryWith(WITH_EN));
    expect(finance?.localized?.en?.name).toBe("Finance");
    const en = localizeTemplate(finance as never, "en");
    expect(en).toMatchObject({
      name: "Finance",
      title: "Finance",
      roleDescription: "Tracks bills.",
      routine: "Every Monday at 9am",
    });
    expect(en.systemPrompt).toContain("user's language");
    expect(en.sample).toEqual([
      { app: "google-sheets", text: "Found 3 overdue bills" },
      { text: "Separated amount and due date" },
    ]);
    // What is language-free stays as it was.
    expect(en.apps).toEqual(["google-sheets", "gmail-mcp"]);
    expect(en.avatarSeed).toBe(finance?.avatarSeed as string);
    // Portuguese asks for nothing: the very same entry.
    expect(localizeTemplate(finance as never, "pt-BR")).toBe(finance as never);
  });

  test("an `en` sample that does not line up with the template is refused, naming the template", async () => {
    const short = WITH_EN.replace(
      `        - text: "Separated amount and due date"\n`,
      "",
    );
    await expect(
      loadAgentTemplates(await directoryWith(short)),
    ).rejects.toThrow('"financeiro" en sample must have the same 2 steps');
    const otherApp = WITH_EN.replace(
      `        - app: "google-sheets"\n          text: "Found 3 overdue bills"`,
      `        - app: "gmail-mcp"\n          text: "Found 3 overdue bills"`,
    );
    await expect(
      loadAgentTemplates(await directoryWith(otherApp)),
    ).rejects.toThrow('"financeiro" en sample step 1 must use the same app');
  });

  test("an `en` block with an empty field is refused", async () => {
    const broken = WITH_EN.replace(
      `      system_prompt: "You are the Finance agent. Reply in the user's language."\n`,
      `      system_prompt: ""\n`,
    );
    await expect(
      loadAgentTemplates(await directoryWith(broken)),
    ).rejects.toThrow('"financeiro" en needs a non-empty "system_prompt"');
  });

  test("the list reads in the asked language, with a template that has no `en` falling back to Portuguese", async () => {
    const { app } = await appFor(await directoryWith(WITH_EN));
    const read = async (query: string) =>
      (
        (await (await app.request(`/api/agents/templates${query}`)).json()) as {
          templates: { id: string; name: string; routine: string }[];
        }
      ).templates;
    const en = await read("?locale=en");
    expect(en.map((entry) => entry.name)).toEqual(["Finance", "Comercial"]);
    expect(en[0]?.routine).toBe("Every Monday at 9am");
    const pt = await read("?locale=pt-BR");
    expect(pt.map((entry) => entry.name)).toEqual(["Financeiro", "Comercial"]);
    // No locale at all is what it has always been: Portuguese.
    expect((await read("")).map((entry) => entry.name)).toEqual([
      "Financeiro",
      "Comercial",
    ]);
  });

  test("the detail page reads in the asked language", async () => {
    const { app } = await appFor(await directoryWith(WITH_EN));
    const detail = async (query: string) =>
      (
        (await (
          await app.request(`/api/agents/templates/financeiro${query}`)
        ).json()) as { template: { name: string; instructions: string } }
      ).template;
    expect((await detail("?locale=en")).instructions).toContain(
      "Reply in the user's language",
    );
    expect((await detail("")).instructions).toContain("Responda em português");
  });

  test("installing in English makes the agent in English, and the number still keeps names apart", async () => {
    const { app, created } = await appFor(await directoryWith(WITH_EN), [
      "Finance",
    ]);
    const response = await app.request(
      "/api/agents/templates/financeiro/install?locale=en",
      { method: "POST" },
    );
    expect(response.status).toBe(201);
    expect(created).toEqual([
      expect.objectContaining({
        name: "Finance 2",
        title: "Finance",
        systemPrompt: expect.stringContaining("Reply in the user's language"),
      }),
    ]);
    // The same template in Portuguese is the Portuguese agent, as before.
    const pt = await appFor(await directoryWith(WITH_EN));
    await pt.app.request("/api/agents/templates/financeiro/install", {
      method: "POST",
    });
    expect(pt.created[0]).toMatchObject({
      name: "Financeiro",
      title: "Finanças",
    });
    expect(pt.created[0]?.systemPrompt).toContain("Responda em português");
  });
});

describe("the shipped templates in English", () => {
  const directory = join(import.meta.dir, "../../examples/empresa");
  // Words that only Portuguese has; "as", "do" and accents in names (Brasília, résumés) are not it.
  const PORTUGUESE =
    /\b(você|não|para|com|sem|uma|seu|sua|pelo|vencid[ao]s?|rascunhos?|aprovação|português|responda)\b/i;

  test("every template has an English card, line for line with the Portuguese one", async () => {
    const templates = await loadAgentTemplates(directory);
    expect(templates.length).toBeGreaterThan(0);
    for (const template of templates) {
      const en = localizeTemplate(template, "en");
      expect(template.localized?.en, template.id).toBeDefined();
      expect(en.sample?.length, template.id).toBe(template.sample?.length);
      expect(en.sample?.map((step) => step.app)).toEqual(
        template.sample?.map((step) => step.app),
      );
      expect(Boolean(en.skill)).toBe(Boolean(template.skill));
      expect(Boolean(en.instructions)).toBe(Boolean(template.instructions));
      const everything = JSON.stringify([
        en.name,
        en.title,
        en.roleDescription,
        en.routine,
        en.systemPrompt,
        en.instructions,
        en.sample,
        en.skill,
      ]);
      expect(everything.match(PORTUGUESE), template.id).toBeNull();
    }
  });

  test("the English prompts keep every rule of the Portuguese ones", async () => {
    const templates = await loadAgentTemplates(directory);
    const prompt = (id: string) =>
      localizeTemplate(
        templates.find((entry) => entry.id === id) as never,
        "en",
      ).systemPrompt;
    // The approval gate, on every agent that talks to someone outside.
    for (const id of [
      "financeiro",
      "comercial",
      "atendimento",
      "agenda",
      "recrutamento",
      "marketing",
      "suporte",
      "concorrencia",
    ]) {
      expect(prompt(id), id).toContain("wait for the 'Send it'");
      expect(prompt(id), id).toContain("No answer, no sending");
      expect(prompt(id), id).toContain("don't answer as if you had read it");
      expect(prompt(id), id).toContain("Reply in the user's language");
    }
    expect(prompt("financeiro")).toContain(
      "Never run or confirm a payment or Pix",
    );
    expect(prompt("financeiro")).toContain(
      "Don't negotiate discounts or deadlines",
    );
    expect(prompt("comercial")).toContain(
      "Don't promise discounts, deadlines, terms or delivery",
    );
    expect(prompt("comercial")).toContain("Cite where each CRM fact came from");
    expect(prompt("agenda")).toContain(
      "Don't create, move or cancel an event without approval",
    );
    expect(prompt("recrutamento")).toContain(
      "Don't reject or turn anyone down on your own",
    );
    expect(prompt("marketing")).toContain(
      "Don't publish or schedule a post without approval",
    );
    expect(prompt("suporte")).toContain(
      "Don't close or change a status in Linear or Intercom without approval",
    );
    expect(prompt("concorrencia")).toContain("without posing as a customer");
    expect(prompt("qa")).toContain("what wasn't verified");
  });
});
