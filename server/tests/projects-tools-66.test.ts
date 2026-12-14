import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SERVER_DIR = join(import.meta.dir, "..");

describe("task 66: project agent tools and summary route", () => {
  test("projectTools exports the 4 CRUD tools and enforces membership + owner checks", () => {
    const source = readFileSync(
      join(SERVER_DIR, "src/projects/tools.ts"),
      "utf8",
    );
    expect(source).toContain('name: "project_list"');
    expect(source).toContain('name: "project_get"');
    expect(source).toContain('name: "project_create"');
    expect(source).toContain('name: "project_update"');
    // Server-side ownership & membership checks
    expect(source).toContain("projectMembers.userId");
    expect(source).toContain('error: "project_not_found"');
    expect(source).toContain('error: "project_manage_forbidden"');
    // Creating a project adds the owner row to project_members inside a transaction
    expect(source).toContain("database.transaction");
    expect(source).toContain('role: "owner"');
  });

  test("server/src/index.ts registers projectTools in loadToolsForActor, builtinCatalog and builtinFor", () => {
    const indexSource = readFileSync(join(SERVER_DIR, "src/index.ts"), "utf8");
    expect(indexSource).toContain(
      'import { projectTools } from "./projects/tools"',
    );
    const occurrences = indexSource.match(/projectTools\(/g) ?? [];
    expect(occurrences.length).toBeGreaterThanOrEqual(3);
  });

  test("projects routes expose GET /:projectId/summary scoped to caller memberships (#353)", () => {
    const routesSource = readFileSync(
      join(SERVER_DIR, "src/projects/routes.ts"),
      "utf8",
    );
    expect(routesSource).toContain(
      'routes.get("/:projectId/summary", requireUser',
    );
    expect(routesSource).toContain("recentChannels:");
    expect(routesSource).toContain("recentFiles:");
    expect(routesSource).toContain("findReadableRow(actor");
  });
});
