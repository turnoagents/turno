import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  createPersonalLearningRoutes,
  type PersonalLearningRouteDeps,
} from "../src/learning/sharing-routes";
import type { LearnedSkillContent } from "@openbot/shared/learning";
import type { SkillApprovalStore } from "../src/learning/approvals";
import type { LearningSharingStore } from "../src/learning/sharing";
import type { LearningSettingsStore } from "../src/learning/settings";

const ada = "skill-privacy-ada";

const cleanerSkill: LearnedSkillContent = {
  name: "invoice-helper",
  description: "Reads invoices for the finance team",
  files: [
    {
      path: "SKILL.md",
      text: "Write to ada@example.com or call +1 415 555 0134. Never share the account number 4111 1111 1111 1111.",
    },
  ],
};

const cleanSkill: LearnedSkillContent = {
  name: "tidy-notes",
  description: "Turns meeting notes into a tidy summary",
  files: [{ path: "SKILL.md", text: "Summarise the notes in five bullets." }],
};

function app(options: {
  skill?: LearnedSkillContent | null;
  opened?: string[];
}) {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: ada,
      email: `${ada}@example.test`,
      role: "user",
    });
    await next();
  };
  const opened = new Set(options.opened ?? []);
  const changed: Array<{ name: string; open: boolean }> = [];
  const store = {
    read: async () => ({ mode: "everyone" as const, openSkills: [...opened] }),
    setSkillOpen: async (_userId: string, name: string, open: boolean) => {
      changed.push({ name, open });
      if (open) opened.add(name);
      else opened.delete(name);
      return true;
    },
  } as unknown as LearningSharingStore;
  const skill = options.skill === undefined ? cleanerSkill : options.skill;
  const deps: PersonalLearningRouteDeps = {
    store,
    approvals: {} as SkillApprovalStore,
    skillsOf: async () => ({
      skills: [
        skill
          ? { name: skill.name, description: skill.description }
          : cleanSkill,
      ]
        .filter((one): one is { name: string; description: string } =>
          Boolean(one),
        )
        .map((one) => ({ name: one.name, description: one.description })),
    }),
    skillOf: async (_userId, name) => (skill?.name === name ? skill : null),
    invalidate: () => {},
    sharingAllowed: async () => true,
    settings: {} as LearningSettingsStore,
    scopesFor: async () => [],
  };
  return { app: createPersonalLearningRoutes(deps, requireUser), changed };
}

async function put(
  route: ReturnType<typeof app>["app"],
  name: string,
  body: unknown,
) {
  const response = await route.request(`/skills/${name}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

describe("#795 sharing a skill with private details needs an explicit confirmation", () => {
  test("opening a skill whose files hold an e-mail, phone or card number answers 409 and changes nothing", async () => {
    const { app: route, changed } = app({});
    const answer = await put(route, "invoice-helper", { open: true });
    expect(answer.status).toBe(409);
    expect(answer.body.requiresConfirmation).toBe(true);
    expect(Array.isArray(answer.body.achados)).toBe(true);
    expect((answer.body.achados as unknown[]).length).toBeGreaterThan(0);
    expect(answer.body.textoLimpo).toBeString();
    expect(changed).toHaveLength(0);
  });

  test("the same PUT with an unknown confirm value is refused, so no client can invent one", async () => {
    const { app: route, changed } = app({});
    const answer = await put(route, "invoice-helper", {
      open: true,
      confirm: "yes",
    });
    expect(answer.status).toBe(400);
    expect(changed).toHaveLength(0);
  });

  test("as-is and clean both open, and are recorded as the mode", async () => {
    const asIs = app({});
    const first = await put(asIs.app, "invoice-helper", {
      open: true,
      confirm: "as_is",
    });
    expect(first.status).toBe(200);
    expect(first.body.shareMode).toBe("as_is");
    expect(first.body.textoLimpo).toBeUndefined();

    const clean = app({});
    const second = await put(clean.app, "invoice-helper", {
      open: true,
      confirm: "clean",
    });
    expect(second.status).toBe(200);
    expect(second.body.shareMode).toBe("clean");
    expect(second.body.textoLimpo).toBeString();
    expect(second.body.textoLimpo as string).not.toContain("ada@example.com");
  });

  test("a clean skill opens without any confirmation, and closing is never blocked", async () => {
    const clean = app({ skill: cleanSkill });
    const opened = await put(clean.app, "tidy-notes", { open: true });
    expect(opened.status).toBe(200);
    expect(opened.body.shareMode).toBe("clean_no_findings");

    const closing = app({ opened: ["invoice-helper"] });
    const closed = await put(closing.app, "invoice-helper", { open: false });
    expect(closed.status).toBe(200);
    expect(closed.body.open).toBe(false);
  });

  test("the preview route reads the skill's file text, not its file objects", async () => {
    const { app: route } = app({});
    const response = await route.request(
      "/skills/invoice-helper/privacy-preview",
    );
    expect(response.status).toBe(200);
    const preview = (await response.json()) as {
      achados: Array<{ tipo: string }>;
      textoLimpo: string;
    };
    expect(preview.achados.length).toBeGreaterThan(0);
    expect(preview.textoLimpo).not.toContain("ada@example.com");
  });
});
