import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  approveSkill,
  listSkillSuggestions,
  initSkillRecord,
  quarantineNewSkills,
  rejectSkill,
  SkillError,
} from "../src/learning/hermes-skills";

let profile: string;

beforeEach(async () => {
  profile = mkdtempSync(join(tmpdir(), "hermes-skills-"));
  await initSkillRecord(profile);
});
afterEach(() => rmSync(profile, { recursive: true, force: true }));

/** Writes a skill the way the Hermes does: `skills/<category>/<name>/SKILL.md`. */
function writeSkill(key: string, body: string, root = "skills") {
  const dir = join(profile, root, ...key.split("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), body);
}

const loaded = (key: string) =>
  existsSync(join(profile, "skills", ...key.split("/"), "SKILL.md"));
const waiting = (key: string) =>
  existsSync(join(profile, "skills-pending", ...key.split("/"), "SKILL.md"));

describe("skills the Hermes creates wait for the person", () => {
  test("a skill already in the profile when its record is made is taken as approved, not suggested", async () => {
    const older = mkdtempSync(join(tmpdir(), "hermes-skills-old-"));
    try {
      writeSkill("organiza/inbox", "# Inbox\n", "skills");
      const dir = join(older, "skills", "organiza", "inbox");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), "# Inbox\n");
      await initSkillRecord(older);
      expect(await quarantineNewSkills(older)).toEqual([]);
      expect(
        existsSync(join(older, "skills", "organiza", "inbox", "SKILL.md")),
      ).toBe(true);
    } finally {
      rmSync(older, { recursive: true, force: true });
    }
  });

  test("a new skill leaves the loaded folder and is shown as a suggestion", async () => {
    writeSkill("pesquisa/resumo", "# Resumo\n1. ler\n2. escrever\n");
    const [suggestion] = await quarantineNewSkills(profile);
    expect(suggestion?.key).toBe("pesquisa/resumo");
    expect(suggestion?.body).toContain("2. escrever");
    expect(loaded("pesquisa/resumo")).toBe(false);
    expect(waiting("pesquisa/resumo")).toBe(true);
  });

  test("scanning again does not suggest the same skill twice", async () => {
    writeSkill("pesquisa/resumo", "# Resumo\n");
    await quarantineNewSkills(profile);
    expect(await quarantineNewSkills(profile)).toHaveLength(1);
    expect(await listSkillSuggestions(profile)).toHaveLength(1);
  });

  test("approving with the shown content puts it back where the Hermes loads it", async () => {
    writeSkill("pesquisa/resumo", "# Resumo\n");
    const [suggestion] = await quarantineNewSkills(profile);
    await approveSkill(profile, suggestion!.key, suggestion!.hash);
    expect(loaded("pesquisa/resumo")).toBe(true);
    expect(waiting("pesquisa/resumo")).toBe(false);
    expect(await quarantineNewSkills(profile)).toEqual([]);
  });

  test("approving a skill whose content changed after it was shown is refused and changes nothing", async () => {
    writeSkill("pesquisa/resumo", "# Resumo\n");
    const [suggestion] = await quarantineNewSkills(profile);
    writeFileSync(
      join(profile, "skills-pending", "pesquisa", "resumo", "SKILL.md"),
      "# Outro\n",
    );
    await expect(
      approveSkill(profile, suggestion!.key, suggestion!.hash),
    ).rejects.toBeInstanceOf(SkillError);
    expect(loaded("pesquisa/resumo")).toBe(false);
    expect(waiting("pesquisa/resumo")).toBe(true);
  });

  test("a skill the Hermes seeded from its own bundle is trusted, not held back", async () => {
    writeSkill("research/arxiv", "# arXiv\n");
    writeFileSync(
      join(profile, "skills", ".bundled_manifest"),
      "arxiv:abc123\n",
    );
    expect(await quarantineNewSkills(profile)).toEqual([]);
    expect(loaded("research/arxiv")).toBe(true);
  });

  test("rejecting deletes the skill, so the Hermes cannot load it", async () => {
    writeSkill("pesquisa/resumo", "# Resumo\n");
    await quarantineNewSkills(profile);
    await rejectSkill(profile, "pesquisa/resumo");
    expect(loaded("pesquisa/resumo")).toBe(false);
    expect(waiting("pesquisa/resumo")).toBe(false);
    expect(await listSkillSuggestions(profile)).toEqual([]);
  });

  test("an approved skill the agent edits is taken out again until it is approved", async () => {
    writeSkill("pesquisa/resumo", "# Resumo\n");
    const [suggestion] = await quarantineNewSkills(profile);
    await approveSkill(profile, suggestion!.key, suggestion!.hash);
    writeFileSync(
      join(profile, "skills", "pesquisa", "resumo", "SKILL.md"),
      "# Resumo editado\n",
    );
    const again = await quarantineNewSkills(profile);
    expect(again.map((s) => s.key)).toEqual(["pesquisa/resumo"]);
    expect(loaded("pesquisa/resumo")).toBe(false);
  });

  test("the record of approvals is written with private permissions", async () => {
    writeSkill("pesquisa/resumo", "# Resumo\n");
    await quarantineNewSkills(profile);
    const record = JSON.parse(
      readFileSync(join(profile, "openbot-skills.json"), "utf8"),
    );
    expect(record.version).toBe(1);
    expect(Object.keys(record.pending)).toEqual(["pesquisa/resumo"]);
  });

  test("a name that could leave the skills folder is refused", async () => {
    await quarantineNewSkills(profile);
    await expect(rejectSkill(profile, "../escape")).rejects.toBeInstanceOf(
      SkillError,
    );
    await expect(approveSkill(profile, "a/b/c", "x")).rejects.toBeInstanceOf(
      SkillError,
    );
    await expect(rejectSkill(profile, "/etc/passwd")).rejects.toBeInstanceOf(
      SkillError,
    );
  });
});
