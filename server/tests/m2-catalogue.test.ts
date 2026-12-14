import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { validateTenantPackage } from "../src/tenant-package";

/**
 * The shipped catalogue, parsed exactly as the server parses it at boot.
 *
 * The ten skills whose helper files are not in the package stay in `skills.yaml` with
 * `available: false` so their text and provenance are not lost; the parser must drop them before
 * they reach the catalogue or a Bot. A change that lets one through is a broken skill on a screen.
 */
const skills = readFileSync(
  new URL("../../examples/empresa/skills.yaml", import.meta.url),
  "utf8",
);

function catalogue() {
  return validateTenantPackage({
    brand: "tenant: { id: turno, product_name: Turno }",
    agents: "agents: []",
    channels: "channels: []",
    model:
      "model: { provider: openai, credential_secret_ref: openai-key, default_model: gpt-5.6-terra }",
    knowledge: "sources: []",
    themeCss: "",
    skills,
  });
}

describe("the M2 catalogue", () => {
  test("ships the fourteen self-contained skills and hides the ten with missing assets", () => {
    const parsed = catalogue();
    expect(parsed.skills).toHaveLength(14);
    expect(parsed.skills.map((skill) => skill.slug).sort()).toEqual(
      [
        "architecture-diagram",
        "claude-design",
        "codebase-inspection",
        "competitor-news-monitor",
        "create-verification-skill",
        "data-dashboards",
        "document-to-action-items",
        "email-inbox-triage",
        "humanizer",
        "meeting-action-items",
        "notion",
        "requesting-code-review",
        "test-driven-development",
        "weekly-review-planning",
      ].sort(),
    );
    for (const hidden of [
      "docx",
      "pdf",
      "xlsx",
      "powerpoint",
      "google-workspace",
      "grounded-citations",
      "arxiv",
      "github",
      "systematic-debugging",
      "blocked-page-recovery",
    ])
      expect(parsed.skills.some((skill) => skill.slug === hidden)).toBe(false);
  });

  test("every visible skill carries category, licence and its source", () => {
    for (const skill of catalogue().skills) {
      expect(skill.category).toBeTruthy();
      expect(skill.license).toBeTruthy();
      expect(skill.sourceUrl).toMatch(/^https:\/\//);
      expect(skill.instructions).not.toContain("Nota do Turno");
    }
  });
});
