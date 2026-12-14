import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  buildSharedCleanPayload,
  computeSkillSourceDigest,
  parseSharedCleanPayload,
  previewSkillPrivacy,
} from "../src/learning/privacy";
import { mergeLearnedSkills } from "../src/learning/runtime";
import type { OpenSkillSource } from "../src/learning/sharing";
import { createPersonalLearningRoutes } from "../src/learning/sharing-routes";

const DB_PROTO = ["postgres", "://"].join("");
const SAMPLE_SECRET_BODY = [
  "# Deploy checklist",
  "Contact alice@acme.example or +55 11 98765-4321 before running.",
  `Connection: ${DB_PROTO}admin:s3cr3tpass@db.internal.example:5432/prod`,
].join("\n");

function makeRequireUser(userId = "user-1") {
  return async (
    context: { set: (key: string, value: unknown) => void },
    next: () => Promise<void>,
  ) => {
    context.set("actor", { id: userId, role: "user", email: "a@acme.example" });
    await next();
  };
}

describe("#795 skill privacy — clean shared copy, Sentinel P1/P2/P3 & fail-closed gate", () => {
  test("previewSkillPrivacy detects and redacts email, phone, and credentials", () => {
    const preview = previewSkillPrivacy(SAMPLE_SECRET_BODY);
    expect(preview.achados.length).toBeGreaterThanOrEqual(3);
    expect(preview.textoLimpo).not.toContain("alice@acme.example");
    expect(preview.textoLimpo).not.toContain("98765-4321");
    expect(preview.textoLimpo).not.toContain("s3cr3tpass");
    expect(preview.limpoSemAchados).toBe(false);
  });

  test("Sentinel P1: catches all 9 privacy samples (CPF, CNPJ, address/CEP, client ID, internal host, intl phone, bank account, passport, lowercase role name)", () => {
    const samples: Array<{
      input: string;
      forbidden: string[];
      expectedType: string;
    }> = [
      {
        input: "CPF do titular: 123.456.789-09.",
        forbidden: ["123.456.789-09"],
        expectedType: "cpf",
      },
      {
        input: "CNPJ da empresa: 12.345.678/0001-90.",
        forbidden: ["12.345.678/0001-90"],
        expectedType: "cnpj",
      },
      {
        input: "Entregar na Rua das Flores 123, CEP 01310-100.",
        forbidden: ["Rua das Flores 123", "01310-100"],
        expectedType: "cep",
      },
      {
        input: "O cliente 99482 tem prioridade.",
        forbidden: ["99482"],
        expectedType: "client_id",
      },
      {
        input: "Host interno: db.internal.example.",
        forbidden: ["db.internal.example"],
        expectedType: "internal_host",
      },
      {
        input: "Ligar para +351 912 345 678.",
        forbidden: ["+351 912 345 678", "912 345 678"],
        expectedType: "phone",
      },
      {
        input: "Conta bancaria 12345-6 agencia 0001.",
        forbidden: ["12345-6", "0001"],
        expectedType: "bank_account",
      },
      {
        input: "Passaporte FR1234567.",
        forbidden: ["FR1234567"],
        expectedType: "passport",
      },
      {
        input: "A gerente mariana costa aprovou.",
        forbidden: ["mariana costa"],
        expectedType: "name",
      },
    ];

    for (const sample of samples) {
      const result = previewSkillPrivacy(sample.input);
      expect(result.achados.length).toBeGreaterThan(0);
      expect(result.achados.some((a) => a.tipo === sample.expectedType)).toBe(
        true,
      );
      for (const token of sample.forbidden) {
        expect(result.textoLimpo).not.toContain(token);
      }
    }

    // Invalid unmasked 11-digit and 14-digit numbers must not produce false positives.
    const safeNumbers = previewSkillPrivacy(
      "Lote 12345678901 e serie 12345678901234.",
    );
    expect(safeNumbers.achados).toHaveLength(0);
  });

  test("PUT with confirm='clean' persists per-file JSON copy without mutating the author's skill", async () => {
    const authorOriginalBody = SAMPLE_SECRET_BODY;
    const savedCalls: Array<{
      userId: string;
      name: string;
      open: boolean;
      options?: { sharedBody?: string | null; sourceDigest?: string | null };
    }> = [];
    const routes = createPersonalLearningRoutes(
      {
        store: {
          read: async () => ({ mode: "choose", openSkills: [] }),
          setMode: async (_u, mode) => ({ from: "closed", to: mode }),
          setSkillOpen: async (userId, name, open, options) => {
            savedCalls.push({ userId, name, open, options });
            return true;
          },
          openSources: async () => [],
        } as never,
        invalidate: () => {},
        sharingAllowed: async () => true,
        skillsOf: async () => ({
          skills: [{ name: "deploy-check", description: "Deploy checklist" }],
        }),
        approvals: {} as never,
        settings: {} as never,
        scopesFor: async () => [],
        listSkills: async () => [],
        skillOf: async () => ({
          name: "deploy-check",
          description: "Deploy checklist",
          files: [{ path: "SKILL.md", text: authorOriginalBody }],
        }),
      },
      makeRequireUser() as never,
    );

    const gate = await routes.request("/skills/deploy-check", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ open: true }),
    });
    expect(gate.status).toBe(409);
    expect(savedCalls.length).toBe(0);

    const clean = await routes.request("/skills/deploy-check", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ open: true, confirm: "clean" }),
    });
    expect(clean.status).toBe(200);
    const body = (await clean.json()) as {
      shareMode: string;
      textoLimpo: string;
    };
    expect(body.shareMode).toBe("clean");
    expect(body.textoLimpo).not.toContain("alice@acme.example");
    expect(body.textoLimpo).not.toContain("s3cr3tpass");
    expect(savedCalls).toHaveLength(1);
    const parsed = parseSharedCleanPayload(
      savedCalls[0]?.options?.sharedBody ?? "",
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.files).toHaveLength(1);
    expect(parsed?.files[0]?.path).toBe("SKILL.md");
    expect(parsed?.files[0]?.body).not.toContain("alice@acme.example");
    expect(savedCalls[0]?.options?.sourceDigest).toBe(
      computeSkillSourceDigest({
        description: "Deploy checklist",
        files: [{ path: "SKILL.md", text: authorOriginalBody }],
      }),
    );
    expect(authorOriginalBody).toBe(SAMPLE_SECRET_BODY);
  });

  test("Sentinel P1: confirm='clean' with 0 findings still persists shared_body; files: [] returns 503", async () => {
    const savedCalls: Array<{
      options?: { sharedBody?: string | null; sourceDigest?: string | null };
    }> = [];
    const routesFor = (files: Array<{ path: string; text: string }>) =>
      createPersonalLearningRoutes(
        {
          store: {
            read: async () => ({ mode: "choose", openSkills: [] }),
            setMode: async (_u, mode) => ({ from: "closed", to: mode }),
            setSkillOpen: async (_u, _n, _o, options) => {
              savedCalls.push({ options });
              return true;
            },
            openSources: async () => [],
          } as never,
          invalidate: () => {},
          sharingAllowed: async () => true,
          skillsOf: async () => ({
            skills: [{ name: "clean-skill", description: "Generic steps" }],
          }),
          approvals: {} as never,
          settings: {} as never,
          scopesFor: async () => [],
          listSkills: async () => [],
          skillOf: async () => ({
            name: "clean-skill",
            description: "Generic steps",
            files,
          }),
        },
        makeRequireUser() as never,
      );

    // Empty files array must fail closed with 503 and never open as clean_no_findings.
    const emptyRes = await routesFor([]).request("/skills/clean-skill", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ open: true }),
    });
    expect(emptyRes.status).toBe(503);
    expect(savedCalls).toHaveLength(0);

    // 0 findings with at least one readable file + confirm="clean" writes sharedBody.
    const cleanZero = await routesFor([
      { path: "SKILL.md", text: "Step 1: run checks.\nStep 2: summarize." },
    ]).request("/skills/clean-skill", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ open: true, confirm: "clean" }),
    });
    expect(cleanZero.status).toBe(200);
    expect(savedCalls).toHaveLength(1);
    expect(
      parseSharedCleanPayload(savedCalls[0]?.options?.sharedBody ?? ""),
    ).not.toBeNull();
  });

  test("as_is clears an older cleaned copy", async () => {
    const saved: Array<{ options?: { sharedBody?: string | null } }> = [];
    const routes = createPersonalLearningRoutes(
      {
        store: {
          read: async () => ({ mode: "choose", openSkills: [] }),
          setMode: async (_u, mode) => ({ from: "closed", to: mode }),
          setSkillOpen: async (_u, _n, _o, options) => {
            saved.push({ options });
            return true;
          },
          openSources: async () => [],
        } as never,
        invalidate: () => {},
        sharingAllowed: async () => true,
        skillsOf: async () => ({
          skills: [{ name: "deploy-check", description: "Deploy checklist" }],
        }),
        approvals: {} as never,
        settings: {} as never,
        scopesFor: async () => [],
        listSkills: async () => [],
        skillOf: async () => ({
          name: "deploy-check",
          description: "Deploy checklist",
          files: [{ path: "SKILL.md", text: SAMPLE_SECRET_BODY }],
        }),
      },
      makeRequireUser() as never,
    );
    const response = await routes.request("/skills/deploy-check", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ open: true, confirm: "as_is" }),
    });
    expect(response.status).toBe(200);
    expect(saved[0]?.options?.sharedBody).toBeNull();
  });

  test("fail-closed (Sentinel P2): 503 and no open when skillOf is absent, throws or returns null", async () => {
    const savedCalls: unknown[] = [];
    const baseSharing = {
      read: async () => ({ mode: "choose", openSkills: [] }),
      setMode: async (_u: string, mode: string) => ({
        from: "closed",
        to: mode,
      }),
      setSkillOpen: async (...args: unknown[]) => {
        savedCalls.push(args);
        return true;
      },
      openSources: async () => [],
    } as never;
    const cases = [
      undefined,
      async () => {
        throw new Error("storage offline");
      },
      async () => null,
    ];
    for (const skillOf of cases) {
      const routes = createPersonalLearningRoutes(
        {
          store: baseSharing,
          invalidate: () => {},
          sharingAllowed: async () => true,
          skillsOf: async () => ({
            skills: [{ name: "deploy-check", description: "Deploy checklist" }],
          }),
          approvals: {} as never,
          settings: {} as never,
          scopesFor: async () => [],
          listSkills: async () => [],
          ...(skillOf ? { skillOf } : {}),
        },
        makeRequireUser() as never,
      );
      const response = await routes.request("/skills/deploy-check", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ open: true }),
      });
      expect(response.status).toBe(503);
    }
    expect(savedCalls).toHaveLength(0);
  });

  test("Sentinel P2.1 & P3: mergeLearnedSkills serves per-file clean copy for 2 files and re-cleans after edits", () => {
    const secondFileRaw =
      "Backup notes: CPF 123.456.789-09 and host db.internal.example.";
    const payload = buildSharedCleanPayload({
      description: "Deploy checklist",
      files: [
        { path: "SKILL.md", text: SAMPLE_SECRET_BODY },
        { path: "notes.md", text: secondFileRaw },
      ],
    });
    const source: OpenSkillSource = {
      userId: "author-1",
      containerId: "personal:author-1",
      skills: new Set(["deploy-check"]),
      sharedBodies: new Map([
        [
          "deploy-check",
          { body: JSON.stringify(payload), sourceDigest: payload.digest },
        ],
      ]),
    };
    const snapshot = (skillBody: string, notesBody: string) =>
      Object.freeze({
        revision: "r1",
        etag: '"r1"',
        skills: Object.freeze([
          Object.freeze({
            name: "deploy-check",
            description: "Deploy checklist",
            files: Object.freeze([
              Object.freeze({
                path: "SKILL.md",
                size: Buffer.byteLength(skillBody),
                sha256: createHash("sha256").update(skillBody).digest("hex"),
                text: skillBody,
              }),
              Object.freeze({
                path: "notes.md",
                size: Buffer.byteLength(notesBody),
                sha256: createHash("sha256").update(notesBody).digest("hex"),
                text: notesBody,
              }),
            ]),
          }),
        ]),
      }) as never;

    const merged = mergeLearnedSkills({
      opened: [
        {
          source,
          withheld: new Set(),
          snapshot: snapshot(SAMPLE_SECRET_BODY, secondFileRaw),
        },
      ],
    });
    const servedSkill = merged?.skills[0]?.files.find(
      (file) => file.path === "SKILL.md",
    );
    const servedNotes = merged?.skills[0]?.files.find(
      (file) => file.path === "notes.md",
    );
    expect(servedSkill?.text).toBe(payload.files[0]?.body);
    expect(servedSkill?.text).not.toContain("alice@acme.example");
    expect(servedSkill?.text).not.toContain("Backup notes");
    expect(servedNotes?.text).toBe(payload.files[1]?.body);
    expect(servedNotes?.text).not.toContain("123.456.789-09");
    expect(servedNotes?.text).not.toContain("db.internal.example");

    const edited = `${SAMPLE_SECRET_BODY}\nNew contact: bob@acme.example`;
    const remerged = mergeLearnedSkills({
      opened: [
        {
          source,
          withheld: new Set(),
          snapshot: snapshot(edited, secondFileRaw),
        },
      ],
    });
    const reServed = remerged?.skills[0]?.files.find(
      (file) => file.path === "SKILL.md",
    );
    expect(reServed?.text).not.toContain("bob@acme.example");
  });
});
