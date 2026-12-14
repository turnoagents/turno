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
  AGENT_TEMPLATE_AREAS,
  installName,
  loadAgentTemplates,
} from "../src/agents/templates";
import type { AppVariables } from "../src/auth/guards";

const actor = { id: "user-1", email: "member@openbot.test", role: "user" };

const TEMPLATES = `templates:
  - id: "financeiro"
    name: "Financeiro"
    title: "Finanças"
    role_description: "Acompanha contas e prepara cobranças para revisão."
    avatar_seed: "turno2:circle:bright:none:mint"
    type: "built-in"
    system_prompt: "Você é o agente de Financeiro. Nunca envie cobranças sem aprovação."
    apps: ["google-sheets", "gmail"]
    routine: "Toda segunda às 9h"
`;

const QA_TEMPLATE = `templates:
  - id: "qa"
    name: "QA e Testes"
    title: "Qualidade"
    role_description: "Revisa entregas com evidência."
    avatar_seed: "turno2:hexagon:focus:clipboard:blue"
    type: "built-in"
    system_prompt: "Você é o agente de QA."
    instructions: |
      Nunca aprove sem evidência.
      Diga o que não foi verificado.
    apps: []
    routine: "Dias úteis às 18h"
    skill:
      title: "Revisão de entrega"
      summary: "Passo a passo e um modelo de REVIEW.md."
      instructions: |
        # Revisão de entrega
        Rode o fluxo real e guarde a prova.
`;

async function directoryWith(contents: string | null): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "agent-templates-"));
  if (contents !== null) {
    await writeFile(join(directory, "agent-templates.yaml"), contents);
  }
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

describe("agent templates", () => {
  test("reads the template file into camelCase entries", async () => {
    const templates = await loadAgentTemplates(await directoryWith(TEMPLATES));
    expect(templates).toHaveLength(1);
    expect(templates[0]).toMatchObject({
      id: "financeiro",
      name: "Financeiro",
      roleDescription: "Acompanha contas e prepara cobranças para revisão.",
      avatarSeed: "turno2:circle:bright:none:mint",
      apps: ["google-sheets", "gmail"],
      routine: "Toda segunda às 9h",
    });
    expect(templates[0]?.systemPrompt).toContain("sem aprovação");
  });

  test("a missing file is no templates, not an error", async () => {
    expect(await loadAgentTemplates(await directoryWith(null))).toEqual([]);
  });

  test("a template without its instructions is refused, not installed half-read", async () => {
    const broken = TEMPLATES.replace(/^ *system_prompt: .*\n/m, "");
    await expect(
      loadAgentTemplates(await directoryWith(broken)),
    ).rejects.toThrow('needs a non-empty "system_prompt"');
  });

  test("the first install keeps the name; later ones take the next number", () => {
    expect(installName("Financeiro", [])).toBe("Financeiro");
    expect(installName("Financeiro", ["Comercial"])).toBe("Financeiro");
    expect(installName("Financeiro", ["Financeiro"])).toBe("Financeiro 2");
    expect(
      installName("Financeiro", ["Financeiro", "Financeiro 2", "Outro"]),
    ).toBe("Financeiro 3");
  });

  test("install creates the agent with the template's instructions and face, never overwriting", async () => {
    const created: unknown[] = [];
    const store = {
      async list(_actor: unknown, hidden: boolean) {
        return hidden ? [] : [profile("Financeiro")];
      },
      async create(_actor: unknown, input: unknown) {
        created.push(input);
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
        { directory: await directoryWith(TEMPLATES) },
      ),
    );

    const response = await app.request(
      "/api/agents/templates/financeiro/install",
      { method: "POST" },
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as { apps: string[] };
    expect(body.apps).toEqual(["google-sheets", "gmail"]);
    expect(created).toEqual([
      expect.objectContaining({
        name: "Financeiro 2",
        title: "Finanças",
        visibility: "private",
        avatarSeed: "turno2:circle:bright:none:mint",
        systemPrompt: expect.stringContaining("sem aprovação"),
      }),
    ]);
  });

  test("an unknown template is a 404 and creates nothing", async () => {
    const store = {
      async list() {
        return [];
      },
      async create() {
        throw new Error("must not create");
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
        { directory: await directoryWith(TEMPLATES) },
      ),
    );
    const response = await app.request(
      "/api/agents/templates/nao-existe/install",
      { method: "POST" },
    );
    expect(response.status).toBe(404);
  });

  test("reads the editable instructions and the skill a template carries", async () => {
    const templates = await loadAgentTemplates(
      await directoryWith(QA_TEMPLATE),
    );
    expect(templates[0]?.instructions).toContain("Nunca aprove sem evidência.");
    expect(templates[0]?.skill).toEqual({
      title: "Revisão de entrega",
      summary: "Passo a passo e um modelo de REVIEW.md.",
      instructions: expect.stringContaining("Rode o fluxo real"),
    });
  });

  test("install writes the skill as the person's own copy and gives it to the new agent", async () => {
    const created: unknown[] = [];
    const attached: unknown[] = [];
    const store = {
      async list() {
        return [];
      },
      async create(_actor: unknown, input: unknown) {
        created.push(input);
        return profile("QA e Testes", "agent-qa");
      },
      async softDelete() {
        throw new Error("must not delete");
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
        {
          directory: await directoryWith(QA_TEMPLATE),
          async installSkill(input) {
            attached.push(input);
            return "revisao-de-entrega";
          },
        },
      ),
    );

    const response = await app.request("/api/agents/templates/qa/install", {
      method: "POST",
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      skill?: { slug: string };
    };
    expect(body.skill).toEqual({ slug: "revisao-de-entrega" });
    expect(created).toEqual([
      expect.objectContaining({
        name: "QA e Testes",
        systemPrompt: "Você é o agente de QA.",
        instructions: expect.stringContaining("Diga o que não foi verificado."),
      }),
    ]);
    expect(attached).toEqual([
      expect.objectContaining({
        ownerUserId: actor.id,
        by: actor.email,
        agentId: "agent-qa",
        title: "Revisão de entrega",
        instructions: expect.stringContaining("Rode o fluxo real"),
      }),
    ]);
  });

  test("a template with a skill is refused before creating anything where skills cannot be stored", async () => {
    const store = {
      async list() {
        return [];
      },
      async create() {
        throw new Error("must not create");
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
        { directory: await directoryWith(QA_TEMPLATE) },
      ),
    );
    const response = await app.request("/api/agents/templates/qa/install", {
      method: "POST",
    });
    expect(response.status).toBe(503);
  });
});

const GALLERY_TEMPLATE = `templates:
  - id: "comercial"
    name: "Comercial"
    title: "Vendas"
    role_description: "Organiza propostas e prepara retornos comerciais."
    avatar_seed: "turno2:circle:bright:none:violet"
    system_prompt: "Você é o agente de Comercial."
    instructions: |
      Cite de onde veio cada informação do CRM.
    apps: ["hubspot", "gmail"]
    routine: "Dias úteis às 9h"
    area: "sales"
    version: 2
    updated: "2026-11-13"
    sample:
      - app: "hubspot"
        text: "Listou 4 propostas paradas"
      - text: "Anotou o próximo passo de cada uma"
      - app: "gmail"
        text: "Preparou os retornos como rascunho"
    skill:
      title: "Retorno de proposta"
      summary: "Como retomar uma proposta parada."
      instructions: "Passo a passo."
`;

/** The agent routes with only the templates wired, as the gallery reads them. */
async function galleryApp(
  contents: string,
  stats?: {
    installs: () => Promise<Record<string, number>>;
    ratings?: () => Promise<Record<string, { average: number; count: number }>>;
  },
) {
  const store = {
    async list() {
      return [];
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
      {
        directory: await directoryWith(contents),
        ...(stats ? { stats } : {}),
      },
    ),
  );
  return app;
}

describe("the ready-made agents' gallery", () => {
  test("reads the area, the example run and the sheet of a template", async () => {
    const [template] = await loadAgentTemplates(
      await directoryWith(GALLERY_TEMPLATE),
    );
    expect(template).toMatchObject({
      area: "sales",
      version: 2,
      updated: "2026-11-13",
    });
    expect(template?.sample).toEqual([
      { app: "hubspot", text: "Listou 4 propostas paradas" },
      { text: "Anotou o próximo passo de cada uma" },
      { app: "gmail", text: "Preparou os retornos como rascunho" },
    ]);
  });

  test("a template without them is still read: no area, no example, no sheet", async () => {
    const [template] = await loadAgentTemplates(await directoryWith(TEMPLATES));
    expect(template?.area).toBeUndefined();
    expect(template?.sample).toBeUndefined();
    expect(template?.version).toBeUndefined();
  });

  test.each([
    [
      "an example step that names an app the template does not use",
      GALLERY_TEMPLATE.replace(
        'app: "hubspot"\n        text: "Listou',
        'app: "slack"\n        text: "Listou',
      ),
    ],
    [
      "an example step with no text",
      GALLERY_TEMPLATE.replace(
        'text: "Anotou o próximo passo de cada uma"',
        'text: ""',
      ),
    ],
    [
      "an area that is not a lowercase key",
      GALLERY_TEMPLATE.replace('area: "sales"', 'area: "Vendas e Co"'),
    ],
    [
      "a day that is not a day",
      GALLERY_TEMPLATE.replace(
        'updated: "2026-11-13"',
        'updated: "13/11/2026"',
      ),
    ],
    [
      "a version that is not a whole number",
      GALLERY_TEMPLATE.replace("version: 2", "version: 1.5"),
    ],
  ])(
    "refuses %s, rather than showing a card half-read",
    async (_label, yaml) => {
      expect(loadAgentTemplates(await directoryWith(yaml))).rejects.toThrow(
        /agent-templates\.yaml/,
      );
    },
  );

  test("the list carries the area and the example, and NO stats while the switch is off", async () => {
    const app = await galleryApp(GALLERY_TEMPLATE);
    const body = (await (
      await app.request("/api/agents/templates")
    ).json()) as {
      templates: Record<string, unknown>[];
    };
    expect(body.templates).toHaveLength(1);
    expect(body.templates[0]).toMatchObject({ id: "comercial", area: "sales" });
    expect(body.templates[0]?.sample).toHaveLength(3);
    // Not null, not zero: the key is absent, so there is nothing for a screen to draw or to hide.
    expect("stats" in (body.templates[0] ?? {})).toBe(false);
    // The list stays light: the full instructions wait for the template's own page.
    expect("instructions" in (body.templates[0] ?? {})).toBe(false);
  });

  test("with the switch on, installs are the real count and the rating is null until there is one", async () => {
    const app = await galleryApp(GALLERY_TEMPLATE, {
      installs: async () => ({ comercial: 7 }),
    });
    const body = (await (
      await app.request("/api/agents/templates")
    ).json()) as {
      templates: { stats: { installs: number; rating: unknown } }[];
    };
    expect(body.templates[0]?.stats).toEqual({ installs: 7, rating: null });
  });

  test("with the switch on and a rating source, the average and how many rated come through", async () => {
    const app = await galleryApp(GALLERY_TEMPLATE, {
      installs: async () => ({}),
      ratings: async () => ({ comercial: { average: 4.5, count: 12 } }),
    });
    const body = (await (
      await app.request("/api/agents/templates")
    ).json()) as {
      templates: { stats: { installs: number; rating: unknown } }[];
    };
    // A template nobody installed is 0, not missing.
    expect(body.templates[0]?.stats).toEqual({
      installs: 0,
      rating: { average: 4.5, count: 12 },
    });
  });

  test("a template's own page has the whole instructions, the skills it brings and its sheet", async () => {
    const app = await galleryApp(GALLERY_TEMPLATE);
    const response = await app.request("/api/agents/templates/comercial");
    expect(response.status).toBe(200);
    const { template } = (await response.json()) as {
      template: Record<string, unknown>;
    };
    // The role it runs on, then what the person may edit, in that order.
    expect(template.instructions).toBe(
      "Você é o agente de Comercial.\n\nCite de onde veio cada informação do CRM.\n",
    );
    expect(template.skills).toEqual([
      {
        title: "Retorno de proposta",
        summary: "Como retomar uma proposta parada.",
        instructions: "Passo a passo.",
      },
    ]);
    expect(template).toMatchObject({
      creator: "Turno",
      version: 2,
      updated: "2026-11-13",
    });
    expect("stats" in template).toBe(false);
  });

  test("an unknown template's page is a 404", async () => {
    const app = await galleryApp(GALLERY_TEMPLATE);
    expect((await app.request("/api/agents/templates/nao-existe")).status).toBe(
      404,
    );
  });
});

describe("the shipped templates", () => {
  test("every app a template uses is a connector in the catalogue", async () => {
    const { readFile } = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const packageDir = fileURLToPath(
      new URL("../../examples/empresa", import.meta.url),
    );
    const templates = await loadAgentTemplates(packageDir);
    expect(templates.length).toBe(13);
    const catalogue = await readFile(
      fileURLToPath(new URL("../src/plugins/catalogue.ts", import.meta.url)),
      "utf8",
    );
    const keys = new Set(
      [...catalogue.matchAll(/key: "([^"]+)"/g)].map((match) => match[1]),
    );
    const unknown = templates.flatMap((template) =>
      template.apps
        .filter((app) => !keys.has(app))
        .map((app) => `${template.id}: ${app}`),
    );
    expect(unknown).toEqual([]);
  });

  test("every shipped template says its area, and its example run is 1 to 5 steps in its own apps", async () => {
    const { fileURLToPath } = await import("node:url");
    const packageDir = fileURLToPath(
      new URL("../../examples/empresa", import.meta.url),
    );
    const templates = await loadAgentTemplates(packageDir);
    const missing = templates.filter(
      (template) =>
        !template.area ||
        !(AGENT_TEMPLATE_AREAS as readonly string[]).includes(template.area) ||
        !template.sample ||
        template.sample.length < 1 ||
        template.sample.length > 5 ||
        template.sample.some(
          (step) => step.app !== undefined && !template.apps.includes(step.app),
        ),
    );
    expect(missing.map((template) => template.id)).toEqual([]);
  });
});
