/**
 * Sentinel attacks for delivery 54, #795 side, kept as regression tests: the real sharing store,
 * the real open index and the real merge serve the per-file clean copy stored by task 60.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import {
  createLearningSharingStore,
  createOpenSkillIndex,
} from "../src/learning/sharing";
import { createPersonalLearningRoutes } from "../src/learning/sharing-routes";
import { mergeLearnedSkills } from "../src/learning/runtime";
import {
  buildSharedCleanPayload,
  previewSkillPrivacy,
} from "../src/learning/privacy";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `ataque-54-skill-${randomUUID()}`;
const owner = `${prefix}-owner`;
const stranger = `${prefix}-stranger`;

const DESCRIPTION = "Deploy checklist for the team";
const SKILL_MD = [
  "# Deploy",
  "Contact alice.silva@example.com or +55 11 98888-7777 before running.",
].join("\n");
const REFERENCE_MD = [
  "# Reference",
  "Staging: postgres://admin:s3cret@db.internal.example/app",
].join("\n");

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const file = (path: string, text: string) => ({
  path,
  text,
  size: Buffer.byteLength(text, "utf8"),
  sha256: sha(text),
});
const snapshotOf = (
  description: string,
  files: Array<{ path: string; text: string }>,
) =>
  ({
    revision: "r1",
    etag: '"r1"',
    skills: [
      {
        name: "deploy-check",
        description,
        files: files.map((entry) => file(entry.path, entry.text)),
      },
    ],
  }) as never;
const wholeText = (description: string, files: Array<{ text: string }>) =>
  [description, ...files.map((entry) => entry.text)].join("\n\n");

async function openClean(
  sharing: ReturnType<typeof createLearningSharingStore>,
  description: string,
  files: Array<{ path: string; text: string }>,
) {
  // The runtime stores and serves per-file JSON v2; a plain joined body is treated as stale.
  const payload = buildSharedCleanPayload({ description, files });
  const sharedBody = JSON.stringify(payload);
  await sharing.setSkillOpen(owner, "deploy-check", true, {
    sharedBody,
    sourceDigest: payload.digest,
  });
  return {
    digest: payload.digest,
    body: payload.files[0].body,
    sharedBody,
    payload,
  };
}

function skillFromSources(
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
          files: Array<{
            path: string;
            text: string;
            size?: number;
            sha256?: string;
          }>;
        }>;
      }
    | undefined;
  const skill = merged?.skills.find((entry) => entry.name === "deploy-check");
  if (!skill) throw new Error("deploy-check not merged");
  return {
    source,
    skill,
    primary: skill.files.find((entry) => entry.path === "SKILL.md")!,
    reference: skill.files.find((entry) => entry.path === "REFERENCE.md"),
  };
}

afterAll(async () => {
  for (const id of [owner, stranger])
    await database
      .delete(users)
      .where(eq(users.id, id))
      .catch(() => {});
  await database.$client.close();
});

describe("risk 1: the real index and the real merge serve the stored clean copy", () => {
  test("shared_body from openSources reaches SKILL.md through openSkillIndex and mergeLearnedSkills", async () => {
    await database
      .insert(users)
      .values([
        { id: owner, email: `${owner}@example.test` },
        { id: stranger, email: `${stranger}@example.test` },
      ])
      .onConflictDoNothing();
    const sharing = createLearningSharingStore(database);
    await sharing.setMode(owner, "choose");
    const { body, digest, sharedBody } = await openClean(sharing, DESCRIPTION, [
      { path: "SKILL.md", text: SKILL_MD },
    ]);

    const index = createOpenSkillIndex({
      read: () => sharing.openSources(),
      ttlMs: 0,
    });
    const sources = await index.sources();
    const { source, primary } = skillFromSources(sources, DESCRIPTION, [
      { path: "SKILL.md", text: SKILL_MD },
    ]);

    expect(source.sharedBodies?.get("deploy-check")).toEqual({
      body: sharedBody,
      sourceDigest: digest,
    });
    expect(primary.text).toBe(body);
    expect(primary.text).not.toContain("alice.silva@example.com");
    expect(primary.text).not.toContain("+55 11 98888-7777");
    expect(primary.size).toBe(Buffer.byteLength(body, "utf8"));
    expect(primary.sha256).toBe(sha(body));
  });

  test("a multi-file skill does not paste REFERENCE.md into SKILL.md", async () => {
    // Open the clean copy for the whole multi-file skill, so the digest matches the runtime and the
    // stored copy IS served (the delivery's single-file tests never reach this path).
    const sharing = createLearningSharingStore(database);
    await sharing.setMode(owner, "choose");
    await openClean(sharing, DESCRIPTION, [
      { path: "SKILL.md", text: SKILL_MD },
      { path: "REFERENCE.md", text: REFERENCE_MD },
    ]);
    const { primary, reference } = skillFromSources(
      await createOpenSkillIndex({
        read: () => sharing.openSources(),
        ttlMs: 0,
      }).sources(),
      DESCRIPTION,
      [
        { path: "SKILL.md", text: SKILL_MD },
        { path: "REFERENCE.md", text: REFERENCE_MD },
      ],
    );
    // Wait for the owner's clean copy to include the reference before asserting the shape.
    const observed = {
      primary: primary.text,
      reference: reference?.text,
      hasEmail: primary.text.includes("alice.silva@example.com"),
      hasSecret: primary.text.includes("s3cret"),
      primaryCarriesReference:
        primary.text.includes("Reference") || primary.text.includes("Staging:"),
    };
    console.info(JSON.stringify({ type: "ataque-54-skill-multi", observed }));
    // Safe expectation: the clean copy of the whole skill may be stored, but the reader's SKILL.md
    // must remain the clean SKILL.md, not a concatenation of every file.
    expect(observed.primaryCarriesReference).toBe(false);
    expect(observed.hasEmail).toBe(false);
    expect(observed.hasSecret).toBe(false);
    expect(observed.reference).not.toContain("s3cret");
  });
});

describe("risk 2: an edit after opening is re-cleaned before it reaches anyone", () => {
  test("a new e-mail, phone or secret in SKILL.md after the clean copy is not served", async () => {
    const sharing = createLearningSharingStore(database);
    await sharing.setMode(owner, "choose");
    await openClean(sharing, DESCRIPTION, [
      { path: "SKILL.md", text: SKILL_MD },
    ]);
    const edited = `${SKILL_MD}\nNew contact: bob.santos@example.com, +55 11 97777-6666`;
    const { primary } = skillFromSources(
      await createOpenSkillIndex({
        read: () => sharing.openSources(),
        ttlMs: 0,
      }).sources(),
      DESCRIPTION,
      [{ path: "SKILL.md", text: edited }],
    );
    console.info(
      JSON.stringify({
        type: "ataque-54-skill-edit",
        served: primary.text,
      }),
    );
    expect(primary.text).not.toContain("bob.santos@example.com");
    expect(primary.text).not.toContain("97777-6666");
  });

  test("a private detail added only to the description or to a non-primary file is cleaned", async () => {
    const sharing = createLearningSharingStore(database);
    await sharing.setMode(owner, "choose");
    await openClean(sharing, DESCRIPTION, [
      { path: "SKILL.md", text: SKILL_MD },
      { path: "REFERENCE.md", text: REFERENCE_MD },
    ]);
    const editedDescription = `${DESCRIPTION}; urgent line +55 11 95555-4444`;
    const editedReference = `${REFERENCE_MD}\nDave Lima, dave@example.com`;
    const { skill, reference } = skillFromSources(
      await createOpenSkillIndex({
        read: () => sharing.openSources(),
        ttlMs: 0,
      }).sources(),
      editedDescription,
      [
        { path: "SKILL.md", text: SKILL_MD },
        { path: "REFERENCE.md", text: editedReference },
      ],
    );
    console.info(
      JSON.stringify({
        type: "ataque-54-skill-edit-other",
        description: skill.description,
        reference: reference?.text,
      }),
    );
    expect(skill.description).not.toContain("95555-4444");
    expect(reference?.text ?? "").not.toContain("dave@example.com");
  });
});

describe("risk 3: as_is clears the old clean copy and third parties see nothing", () => {
  test("as_is removes the stored clean copy, so readers get the original the author chose", async () => {
    const sharing = createLearningSharingStore(database);
    await sharing.setMode(owner, "choose");
    await openClean(sharing, DESCRIPTION, [
      { path: "SKILL.md", text: SKILL_MD },
    ]);
    const index = createOpenSkillIndex({
      read: () => sharing.openSources(),
      ttlMs: 0,
    });
    expect(
      (await index.sources())
        .find((entry) => entry.userId === owner)
        ?.sharedBodies?.has("deploy-check"),
    ).toBe(true);

    await sharing.setSkillOpen(owner, "deploy-check", true, {
      sharedBody: null,
      sourceDigest: null,
    });
    index.invalidate();
    const sources = await index.sources();
    expect(
      sources
        .find((entry) => entry.userId === owner)
        ?.sharedBodies?.has("deploy-check") ?? false,
    ).toBe(false);
    const { primary } = skillFromSources(sources, DESCRIPTION, [
      { path: "SKILL.md", text: SKILL_MD },
    ]);
    // As-is means exactly that: the original, private detail included.
    expect(primary.text).toContain("alice.silva@example.com");
  });

  test("another person's preview and open attempt are 404, and the listing never carries the author's skill", async () => {
    const changed: string[] = [];
    const routes = createPersonalLearningRoutes(
      {
        store: {
          read: async () => ({ mode: "choose", openSkills: [] }),
          setSkillOpen: async (_userId, name) => {
            changed.push(name);
            return true;
          },
        } as never,
        approvals: { get: async () => null } as never,
        skillsOf: async () => ({
          skills: [{ name: "stranger-skill", description: "Only mine" }],
        }),
        skillOf: async () => null,
        invalidate: () => {},
        sharingAllowed: async () => true,
        settings: {} as never,
        scopesFor: async () => [],
      } as never,
      async (context, next) => {
        context.set("actor", {
          id: stranger,
          email: `${stranger}@example.test`,
          role: "user",
        });
        await next();
      },
    );

    const preview = await routes.request(
      "/skills/deploy-check/privacy-preview",
    );
    expect(preview.status).toBe(404);
    const open = await routes.request("/skills/deploy-check", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ open: true }),
    });
    expect(open.status).toBe(404);
    expect(changed).toEqual([]);
    const listing = await routes.request("/");
    expect(listing.status).toBe(200);
    const bodyText = await listing.text();
    expect(bodyText).not.toContain("deploy-check");
    expect(bodyText).toContain("stranger-skill");
  });
});

describe("risk 5: the cleaner must actually cover common private data", () => {
  test("P1: CPF, CNPJ, address, CEP, customer id, private host and international phone survive the clean preview", () => {
    const samples = [
      ["cpf", "123.456.789-09"],
      ["cnpj", "12.345.678/0001-90"],
      ["address", "Rua das Flores 123"],
      ["cep", "01310-100"],
      ["customer id", "cliente 99482"],
      ["private host", "db.internal.example"],
      ["international phone", "+351 912 345 678"],
      ["bank account", "agencia 0001 conta 12345-6"],
    ] as const;
    const leaked = samples.filter(([, secret]) =>
      previewSkillPrivacy(`Dado interno: ${secret}.`).textoLimpo.includes(
        secret,
      ),
    );
    console.info(JSON.stringify({ type: "ataque-54-skill-cobertura", leaked }));
    expect(leaked).toEqual([]);
  });

  test("P1: a skill whose only private detail is a CPF opens with 'clean_no_findings' and no clean copy", async () => {
    const saved: Array<{ options?: { sharedBody?: string | null } }> = [];
    const cpfSkill = {
      name: "customer-export",
      description: "Exporta o cadastro.",
      files: [
        {
          path: "SKILL.md",
          // No name-like word, so the scanner reports zero findings and the route opens with no
          // confirmation at all; the CPF is the only private detail in the skill.
          text: "CPF do titular: 123.456.789-09.",
        },
      ],
    };
    const routes = createPersonalLearningRoutes(
      {
        store: {
          read: async () => ({ mode: "choose", openSkills: [] }),
          setSkillOpen: async (_userId, _name, _open, options) => {
            saved.push({ options });
            return true;
          },
        } as never,
        approvals: {} as never,
        skillsOf: async () => ({
          skills: [{ name: cpfSkill.name, description: cpfSkill.description }],
        }),
        skillOf: async () => cpfSkill,
        invalidate: () => {},
        sharingAllowed: async () => true,
        settings: {} as never,
        scopesFor: async () => [],
      } as never,
      async (context, next) => {
        context.set("actor", {
          id: owner,
          email: `${owner}@example.test`,
          role: "user",
        });
        await next();
      },
    );
    const response = await routes.request("/skills/customer-export", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ open: true }),
    });
    const body = (await response.json()) as { shareMode?: string };
    console.info(
      JSON.stringify({
        type: "ataque-54-skill-cpf",
        status: response.status,
        shareMode: body.shareMode,
        sharedBody: saved[0]?.options?.sharedBody,
      }),
    );
    // Safe expectation: a CPF is a finding, so the gate must ask before opening and never share it.
    expect(response.status).toBe(409);
    expect(saved[0]?.options?.sharedBody ?? "clean").not.toContain(
      "123.456.789-09",
    );
  });

  test("P1: choosing clean with an e-mail finding still stores the CPF in shared_body", async () => {
    const saved: Array<{ options?: { sharedBody?: string | null } }> = [];
    const mixed = {
      name: "customer-export",
      description: "Exports a customer record",
      files: [
        {
          path: "SKILL.md",
          text: "Contact alice@example.com. CPF do titular: 123.456.789-09.",
        },
      ],
    };
    const routes = createPersonalLearningRoutes(
      {
        store: {
          read: async () => ({ mode: "choose", openSkills: [] }),
          setSkillOpen: async (_userId, _name, _open, options) => {
            saved.push({ options });
            return true;
          },
        } as never,
        approvals: {} as never,
        skillsOf: async () => ({
          skills: [{ name: mixed.name, description: mixed.description }],
        }),
        skillOf: async () => mixed,
        invalidate: () => {},
        sharingAllowed: async () => true,
        settings: {} as never,
        scopesFor: async () => [],
      } as never,
      async (context, next) => {
        context.set("actor", {
          id: owner,
          email: `${owner}@example.test`,
          role: "user",
        });
        await next();
      },
    );
    const response = await routes.request("/skills/customer-export", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ open: true, confirm: "clean" }),
    });
    expect(response.status).toBe(200);
    const sharedBody = saved[0]?.options?.sharedBody ?? "";
    console.info(
      JSON.stringify({ type: "ataque-54-skill-cpf-clean", sharedBody }),
    );
    expect(sharedBody).not.toContain("123.456.789-09");
  });
});

describe("risk 4: a read that fails is 503 and never opens", () => {
  test("skillOf absent, throwing or returning null opens nothing", async () => {
    const saved: unknown[] = [];
    for (const skillOf of [
      undefined,
      async () => {
        throw new Error("storage offline");
      },
      async () => null,
    ]) {
      const routes = createPersonalLearningRoutes(
        {
          store: {
            read: async () => ({ mode: "choose", openSkills: [] }),
            setSkillOpen: async (...args: unknown[]) => {
              saved.push(args);
              return true;
            },
          } as never,
          approvals: {} as never,
          skillsOf: async () => ({
            skills: [{ name: "deploy-check", description: DESCRIPTION }],
          }),
          ...(skillOf ? { skillOf } : {}),
          invalidate: () => {},
          sharingAllowed: async () => true,
          settings: {} as never,
          scopesFor: async () => [],
        } as never,
        async (context, next) => {
          context.set("actor", {
            id: owner,
            email: `${owner}@example.test`,
            role: "user",
          });
          await next();
        },
      );
      const response = await routes.request("/skills/deploy-check", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ open: true }),
      });
      expect(response.status).toBe(503);
    }
    expect(saved).toHaveLength(0);
  });

  test("P3 hardening: a successful read with no SKILL.md opens without a clean copy", async () => {
    const saved: Array<{ options?: { sharedBody?: string | null } }> = [];
    const routes = createPersonalLearningRoutes(
      {
        store: {
          read: async () => ({ mode: "choose", openSkills: [] }),
          setSkillOpen: async (_userId, _name, _open, options) => {
            saved.push({ options });
            return true;
          },
        } as never,
        approvals: {} as never,
        skillsOf: async () => ({
          skills: [{ name: "deploy-check", description: DESCRIPTION }],
        }),
        skillOf: async () => ({
          name: "deploy-check",
          description: DESCRIPTION,
          files: [],
        }),
        invalidate: () => {},
        sharingAllowed: async () => true,
        settings: {} as never,
        scopesFor: async () => [],
      } as never,
      async (context, next) => {
        context.set("actor", {
          id: owner,
          email: `${owner}@example.test`,
          role: "user",
        });
        await next();
      },
    );
    const response = await routes.request("/skills/deploy-check", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ open: true }),
    });
    const body = (await response.json()) as { shareMode?: string };
    console.info(
      JSON.stringify({
        type: "ataque-54-skill-empty-files",
        status: response.status,
        shareMode: body.shareMode,
        sharedBody: saved[0]?.options?.sharedBody,
      }),
    );
    // Safe expectation: a read with no file to inspect is incomplete, not clean.
    expect(response.status).toBe(503);
  });
});
