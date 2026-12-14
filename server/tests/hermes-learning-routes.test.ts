import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createHermesLearningRoutes } from "../src/learning/hermes-routes";
import {
  initSkillRecord,
  quarantineNewSkills,
} from "../src/learning/hermes-skills";

/** A caller who may reach `assistente` only; `secreto` belongs to someone else. */
function app(profileOf: Record<string, string>, calls: string[]) {
  const root = new Hono<{ Variables: { actor: unknown } }>();
  root.use("*", async (context, next) => {
    context.set("actor", { id: "ana" });
    await next();
  });
  root.route(
    "/api/learning/hermes",
    createHermesLearningRoutes({
      profiles: {
        get: async (_actor, agentId) =>
          agentId in profileOf ? ({ id: agentId } as never) : null,
      },
      profileDirFor: (agentId) => {
        calls.push(agentId);
        return profileOf[agentId]!;
      },
      requireUser: async (_context, next) => next(),
    }),
  );
  return root;
}

function profile() {
  const dir = mkdtempSync(join(tmpdir(), "hermes-learning-route-"));
  return dir;
}

describe("the person's view of what a Bot learned", () => {
  test("a Bot the caller cannot reach answers 404 and its profile is never read", async () => {
    const calls: string[] = [];
    const response = await app({ assistente: profile() }, calls).request(
      "/api/learning/hermes/secreto/memories",
    );
    expect(response.status).toBe(404);
    expect(calls).toEqual([]);
  });

  test("suggested skills are listed, and an approval with a stale hash is refused", async () => {
    const dir = profile();
    await initSkillRecord(dir);
    mkdirSync(join(dir, "skills", "pesquisa", "resumo"), { recursive: true });
    writeFileSync(
      join(dir, "skills", "pesquisa", "resumo", "SKILL.md"),
      "# Resumo\n",
    );
    const [shown] = await quarantineNewSkills(dir);
    const routes = app({ assistente: dir }, []);

    const listed = await routes.request(
      "/api/learning/hermes/assistente/skills/suggestions",
    );
    expect(listed.status).toBe(200);
    expect(
      ((await listed.json()) as { suggestions: { key: string }[] })
        .suggestions[0]?.key,
    ).toBe("pesquisa/resumo");

    const refused = await routes.request(
      "/api/learning/hermes/assistente/skills/approve",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: shown!.key, hash: "outro" }),
      },
    );
    expect(refused.status).toBe(400);
  });

  test("an edited memory is written back to its file", async () => {
    const dir = profile();
    writeFileSync(join(dir, "USER.md"), "Ana, gerente\n");
    const routes = app({ assistente: dir }, []);
    const response = await routes.request(
      "/api/learning/hermes/assistente/memories/edit",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "USER.md#0", text: "Ana, diretora" }),
      },
    );
    expect(response.status).toBe(200);
    expect(readFileSync(join(dir, "USER.md"), "utf8")).toBe("Ana, diretora\n");
  });
});
