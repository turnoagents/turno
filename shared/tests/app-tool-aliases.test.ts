import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { isDeclaredTool, toolNamesOf } from "../app-tool-aliases";

describe("app-tool-aliases (#821)", () => {
  test("matches first-party ref directly and via Composio and Arcade aliases", () => {
    expect(
      isDeclaredTool("google-drive/search_files", "google-drive/search_files"),
    ).toBe(true);
    expect(
      isDeclaredTool(
        "google-drive/search_files",
        "composio-googledrive/GOOGLEDRIVE_FIND_FILE",
      ),
    ).toBe(true);
    expect(
      isDeclaredTool(
        "google-drive/search_files",
        "arcade-GoogleDrive/SearchFiles",
      ),
    ).toBe(true);
    expect(
      isDeclaredTool(
        "notion/notion-search",
        "arcade-NotionToolkit/SearchByTitle",
      ),
    ).toBe(true);
    expect(
      isDeclaredTool(
        "notion/notion-fetch",
        "composio-notion/NOTION_GET_PAGE_CONTENT",
      ),
    ).toBe(true);
  });

  test("rejects unrelated apps and actions with similar names", () => {
    expect(
      isDeclaredTool("google-drive/search_files", "arcade-Dropbox/SearchFiles"),
    ).toBe(false);
    expect(
      isDeclaredTool("google-drive/search_files", "other/SearchFiles"),
    ).toBe(false);
    expect(
      isDeclaredTool(
        "google-drive/search_files",
        "composio-googledrive/GOOGLEDRIVE_DELETE_FILE",
      ),
    ).toBe(false);
    expect(
      isDeclaredTool("unknown-app/some_tool", "arcade-GoogleDrive/SearchFiles"),
    ).toBe(false);
  });

  test("toolNamesOf returns the ref itself plus all aliases", () => {
    const names = toolNamesOf("google-drive/search_files");
    expect(names).toContain("google-drive/search_files");
    expect(names).toContain("composio-googledrive/GOOGLEDRIVE_FIND_FILE");
    expect(names).toContain("arcade-GoogleDrive/SearchFiles");
    expect(toolNamesOf("custom/tool")).toEqual(["custom/tool"]);
  });

  test("every non-research app tool in examples/*/skills.yaml has both Composio and Arcade aliases", () => {
    const examplesDir = join(import.meta.dir, "..", "..", "examples");
    const discoveredRefs = new Set<string>();

    for (const entry of readdirSync(examplesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillsPath = join(examplesDir, entry.name, "skills.yaml");
      let raw: string;
      try {
        raw = readFileSync(skillsPath, "utf8");
      } catch {
        continue;
      }
      const parsed = parseYaml(raw) as {
        skills?: Array<{ tools?: string[] }>;
      } | null;
      for (const skill of parsed?.skills ?? []) {
        for (const ref of skill.tools ?? []) {
          if (ref.startsWith("@research/")) continue;
          discoveredRefs.add(ref);
        }
      }
    }

    expect(discoveredRefs.size).toBeGreaterThan(0);
    for (const ref of discoveredRefs) {
      const names = toolNamesOf(ref);
      expect(
        names.some((name) => name.startsWith("composio-")),
        `Missing composio alias for ${ref}`,
      ).toBe(true);
      expect(
        names.some((name) => name.startsWith("arcade-")),
        `Missing arcade alias for ${ref}`,
      ).toBe(true);
    }
  });
});
