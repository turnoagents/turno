/**
 * Sentinel attack suite for the integrated Vértice delivery 54+60 (#795) on top of 778ff2d27.
 *
 * The earlier 54 suite is reused as a regression. This file aims at the per-file clean copy (v2):
 * CPF/CNPJ/phone inside REFERENCE.md and other non-SKILL.md files, a stale copy after the author
 * edits, and the formats the scanner still misses.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { LearnedSkillContent } from "@openbot/shared/learning";
import {
  isValidCpf,
  scanAndCleanSkillPrivacy,
} from "@openbot/shared/skill-privacy";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { learningOpenSkills } from "../src/db/schema/learning";
import { createPersonalLearningRoutes } from "../src/learning/sharing-routes";
import {
  createLearningSharingStore,
  createOpenSkillIndex,
} from "../src/learning/sharing";
import { mergeLearnedSkills } from "../src/learning/runtime";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `ataque-vn-skill-${randomUUID()}`;
const owner = `${prefix}-owner`;
const stranger = `${prefix}-stranger`;
const NAME = "deploy-check";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const file = (path: string, text: string) => ({
  path,
  text,
  size: Buffer.byteLength(text, "utf8"),
  sha256: sha(text),
});
const wholeText = (
  description: string,
  files: Array<{ path: string; text: string }>,
) => [description, ...files.map((entry) => entry.text)].join("\n\n");

function snapshotOf(
  description: string,
  files: Array<{ path: string; text: string }>,
) {
  return {
    revision: "r1",
    etag: '"r1"',
    skills: [
      {
        name: NAME,
        description,
        files: files.map((entry) => file(entry.path, entry.text)),
      },
    ],
  } as never;
}

type FakeSkill = {
  name: string;
  description: string;
  files: Array<{ path: string; text: string | null }>;
};

function routesFor(
  ownerId: string,
  skill: () => FakeSkill | null,
  skillOf: () => Promise<LearnedSkillContent | null> = async () => skill(),
) {
  const sharing = createLearningSharingStore(database);
  const routes = createPersonalLearningRoutes(
    {
      store: sharing,
      approvals: { get: async () => null } as never,
      skillsOf: async () => ({
        skills: skill()
          ? [{ name: NAME, description: skill()!.description }]
          : [],
      }),
      skillOf: async () => await skillOf(),
      containerSkills: undefined,
      invalidate: () => undefined,
      sharingAllowed: async () => true,
      settings: {} as never,
      scopesFor: async () => [],
    },
    async (context, next) => {
      context.set("actor", { id: ownerId, role: "user" } as never);
      await next();
    },
  );
  return { sharing, routes };
}

function mergedSkill(
  sources: Awaited<
    ReturnType<ReturnType<typeof createOpenSkillIndex>["sources"]>
  >,
  description: string,
  files: Array<{ path: string; text: string }>,
) {
  const source = sources.find((entry) => entry.userId === owner);
  if (!source) throw new Error("owner source not in index");
  const merged = mergeLearnedSkills({
    opened: [
      {
        source,
        withheld: new Set(),
        snapshot: snapshotOf(description, files),
      },
    ],
  }) as
    | {
        skills: Array<{
          name: string;
          description: string;
          files: Array<{ path: string; text: string }>;
        }>;
      }
    | undefined;
  const skill = merged?.skills.find((entry) => entry.name === NAME);
  if (!skill) throw new Error("skill not merged");
  const primary = skill.files.find((entry) => entry.path === "SKILL.md");
  const reference = skill.files.find((entry) => entry.path === "REFERENCE.md");
  return { source, skill, primary, reference };
}

const SKILL_MD = "# Deploy\n\nRun the checklist before deploying.";
const REFERENCE_PRIVATE = [
  "# Reference",
  "Staging is at db.internal.example and the contact is alice.silva@example.com.",
  "CPF do responsavel: 123.456.789-09",
  "CNPJ da filial: 11.222.333/0001-81",
  "Telefone: +55 11 98888-7777",
  "Passaporte: AB123456",
  "Conta corrente 12345-6, agencia 0001.",
].join("\n");

afterAll(async () => {
  for (const id of [owner, stranger])
    await database
      .delete(users)
      .where(eq(users.id, id))
      .catch(() => {});
  await database.$client.close();
});

beforeAll(async () => {
  await database
    .insert(users)
    .values([
      { id: owner, email: `${owner}@example.test` },
      { id: stranger, email: `${stranger}@example.test` },
    ])
    .onConflictDoNothing();
  await createLearningSharingStore(database).setMode(owner, "choose");
});

describe("per-file clean copy v2 (#795)", () => {
  test("CPF, CNPJ, phone, passport and bank account in REFERENCE.md are cleaned there, not in SKILL.md", async () => {
    await database
      .insert(users)
      .values([
        { id: owner, email: `${owner}@example.test` },
        { id: stranger, email: `${stranger}@example.test` },
      ])
      .onConflictDoNothing();
    const files = [
      { path: "SKILL.md", text: SKILL_MD },
      { path: "REFERENCE.md", text: REFERENCE_PRIVATE },
    ];
    const description = "Deploy checklist for the team";
    const { sharing, routes } = routesFor(owner, () => ({
      name: NAME,
      description,
      files,
    }));

    const response = await routes.request(`/skills/${NAME}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ open: true, confirm: "clean" }),
    });
    expect(response.status).toBe(200);
    const preview = (await response.json()) as { textoLimpo: string };
    expect(preview.textoLimpo).not.toContain("123.456.789-09");
    expect(preview.textoLimpo).not.toContain("11.222.333/0001-81");
    expect(preview.textoLimpo).not.toContain("+55 11 98888-7777");

    const sources = await createOpenSkillIndex({
      read: () => sharing.openSources(),
      ttlMs: 0,
    }).sources();
    const stored = sources
      .find((entry) => entry.userId === owner)
      ?.sharedBodies?.get(NAME);
    expect(stored?.body).toContain('"version":2');
    expect(stored?.body).not.toContain("123.456.789-09");
    expect(stored?.body).not.toContain("11.222.333/0001-81");
    expect(stored?.body).not.toContain("+55 11 98888-7777");
    expect(stored?.body).toContain("[CPF]");
    expect(stored?.body).toContain("[CNPJ]");
    expect(stored?.body).toContain("[TELEFONE]");

    const { primary, reference } = mergedSkill(sources, description, files);
    expect(primary?.text).toBe(SKILL_MD);
    expect(primary?.text).not.toContain("Reference");
    expect(reference?.text).not.toContain("123.456.789-09");
    expect(reference?.text).not.toContain("11.222.333/0001-81");
    expect(reference?.text).not.toContain("+55 11 98888-7777");
    expect(reference?.text).not.toContain("alice.silva@example.com");
    expect(reference?.text).not.toContain("AB123456");
    expect(reference?.text).not.toContain("12345-6");
    expect(reference?.text).toContain("[CPF]");
    expect(reference?.text).toContain("[CNPJ]");
    expect(reference?.text).toContain("[TELEFONE]");
    console.info(
      JSON.stringify({
        type: "ataque-vn-skill-per-file",
        primary: primary?.text,
        reference: reference?.text,
      }),
    );
  });

  test("a description with CPF is cleaned in the payload and in the merged skill", async () => {
    const description = "Checklist do cliente CPF 123.456.789-09";
    const files = [{ path: "SKILL.md", text: SKILL_MD }];
    const { sharing, routes } = routesFor(owner, () => ({
      name: NAME,
      description,
      files,
    }));
    const response = await routes.request(`/skills/${NAME}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ open: true, confirm: "clean" }),
    });
    expect(response.status).toBe(200);
    const sources = await createOpenSkillIndex({
      read: () => sharing.openSources(),
      ttlMs: 0,
    }).sources();
    const { skill } = mergedSkill(sources, description, files);
    console.info(
      JSON.stringify({
        type: "ataque-vn-skill-description",
        description: skill.description,
      }),
    );
    expect(skill.description).not.toContain("123.456.789-09");
    expect(skill.description).toContain("[CPF]");
  });

  test("the author edits REFERENCE.md after sharing: the reader gets the re-cleaned new text, never the original", async () => {
    const description = "Deploy checklist for the team";
    const before = [
      { path: "SKILL.md", text: SKILL_MD },
      { path: "REFERENCE.md", text: "Staging: db.internal.example" },
    ];
    let current = before;
    const { sharing, routes } = routesFor(owner, () => ({
      name: NAME,
      description,
      files: current,
    }));
    expect(
      (
        await routes.request(`/skills/${NAME}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ open: true, confirm: "clean" }),
        })
      ).status,
    ).toBe(200);

    current = [
      { path: "SKILL.md", text: SKILL_MD },
      {
        path: "REFERENCE.md",
        text: "New contact: bob.santos@example.com, CPF 987.654.321-00",
      },
    ];
    const sources = await createOpenSkillIndex({
      read: () => sharing.openSources(),
      ttlMs: 0,
    }).sources();
    const { reference } = mergedSkill(sources, description, current);
    console.info(
      JSON.stringify({
        type: "ataque-vn-skill-edited-after-share",
        reference: reference?.text,
      }),
    );
    expect(reference?.text).not.toContain("bob.santos@example.com");
    expect(reference?.text).not.toContain("987.654.321-00");
    expect(reference?.text).not.toContain("db.internal.example");
    // The old clean copy would have said "Staging: [HOST]"; the new text must not be replaced by it.
    expect(reference?.text).not.toContain("Staging");
  });

  test("switching to as_is clears the old clean copy; the author's original is then what the reader gets", async () => {
    const description = "Deploy checklist for the team";
    const files = [
      { path: "SKILL.md", text: SKILL_MD },
      { path: "REFERENCE.md", text: REFERENCE_PRIVATE },
    ];
    const { sharing, routes } = routesFor(owner, () => ({
      name: NAME,
      description,
      files,
    }));
    expect(
      (
        await routes.request(`/skills/${NAME}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ open: true, confirm: "clean" }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await routes.request(`/skills/${NAME}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ open: true, confirm: "as_is" }),
        })
      ).status,
    ).toBe(200);
    const sources = await createOpenSkillIndex({
      read: () => sharing.openSources(),
      ttlMs: 0,
    }).sources();
    const source = sources.find((entry) => entry.userId === owner);
    const sharedBody = source?.sharedBodies?.get(NAME);
    expect(sharedBody).toBeUndefined();
  });

  test("a phone typed without separators or with a missing hyphen still reaches the reader (observed)", async () => {
    const samples = ["11988887777", "(11) 988887777", "11 9 8888-7777"];
    const observed = samples.map((raw) => ({
      raw,
      result: scanAndCleanSkillPrivacy(`Telefone: ${raw}`),
    }));
    console.info(
      JSON.stringify({
        type: "ataque-vn-skill-phone-unformatted",
        observed,
      }),
    );
    for (const { raw, result } of observed) {
      expect(isValidCpf(raw.replace(/\D/g, ""))).toBe(false);
      // Safe expectation: a Brazilian mobile number is private in the formats people actually type.
      expect(result.textoLimpo).not.toContain(raw);
    }
  });

  test("a CPF/CNPJ with spaces or a missing separator still reaches the reader (observed)", () => {
    const samples = [
      "CPF: 123 456 789 09",
      "CPF: 123.456.78909",
      "CNPJ: 11 222 333 0001 81",
    ];
    const observed = samples.map((raw) => ({
      raw,
      result: scanAndCleanSkillPrivacy(raw),
    }));
    console.info(
      JSON.stringify({
        type: "ataque-vn-skill-document-id-formats",
        observed,
      }),
    );
    for (const { raw, result } of observed) {
      // Safe expectation: the same document is private whether or not the mask survived a paste.
      expect(result.textoLimpo).not.toContain(raw);
    }
  });

  test("a file path carrying a CPF is copied to the reader unchanged (observed)", async () => {
    const description = "Deploy checklist for the team";
    const files = [
      { path: "SKILL.md", text: SKILL_MD },
      { path: "clientes/123.456.789-09/REFERENCE.md", text: "# Reference" },
    ];
    const { sharing, routes } = routesFor(owner, () => ({
      name: NAME,
      description,
      files,
    }));
    expect(
      (
        await routes.request(`/skills/${NAME}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ open: true, confirm: "clean" }),
        })
      ).status,
    ).toBe(200);
    const sources = await createOpenSkillIndex({
      read: () => sharing.openSources(),
      ttlMs: 0,
    }).sources();
    const { skill } = mergedSkill(sources, description, files);
    const paths = skill.files.map((entry) => entry.path);
    console.info(JSON.stringify({ type: "ataque-vn-skill-path", paths }));
    // Safe expectation: a path is text the reader sees, so a CPF there is no less private.
    expect(paths.join("\n")).not.toContain("123.456.789-09");
    const [storedRow] = await database
      .select({ body: learningOpenSkills.sharedBody })
      .from(learningOpenSkills)
      .where(
        and(
          eq(learningOpenSkills.userId, owner),
          eq(learningOpenSkills.skillName, NAME),
        ),
      );
    expect(storedRow?.body ?? "").not.toContain("123.456.789-09");
    expect(storedRow?.body ?? "").toContain("[CPF]");
  });

  test("opening with no readable file fails closed", async () => {
    const { routes, sharing } = routesFor(
      owner,
      () => ({ name: NAME, description: "empty", files: [] }),
      async () => ({ name: NAME, description: "empty", files: [] }),
    );
    await sharing.setSkillOpen(owner, NAME, false);
    const response = await routes.request(`/skills/${NAME}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ open: true, confirm: "clean" }),
    });
    expect(response.status).toBe(503);
    const read = await sharing.read(owner);
    expect(read.openSkills).not.toContain(NAME);
  });
});
