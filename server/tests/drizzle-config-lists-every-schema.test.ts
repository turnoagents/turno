import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Guard against P1 schema omissions (#774): every table-defining schema file in
 * `server/src/db/schema/` must be listed explicitly in `server/drizzle.config.ts`.
 *
 * `drizzle.config.ts` is read as plain text instead of imported because importing it requires
 * `DATABASE_URL` to be set.
 *
 * Excluded non-table files in `server/src/db/schema/`:
 * - `index.ts`: barrel re-export file only.
 * - `json.ts`: custom Drizzle `jsonb` column type helper (no tables).
 * - `remote-oauth-config.ts`: TypeScript type definition only (no tables).
 */
const NON_TABLE_SCHEMA_FILES = new Set([
  "index.ts",
  "json.ts",
  "remote-oauth-config.ts",
]);

describe("drizzle.config.ts schema list", () => {
  test("lists every table schema file in server/src/db/schema/", () => {
    const serverRoot = join(import.meta.dir, "..");
    const schemaDir = join(serverRoot, "src", "db", "schema");
    const configText = readFileSync(
      join(serverRoot, "drizzle.config.ts"),
      "utf8",
    );

    const schemaFiles = readdirSync(schemaDir)
      .filter(
        (name) => name.endsWith(".ts") && !NON_TABLE_SCHEMA_FILES.has(name),
      )
      .sort();

    expect(schemaFiles.length).toBeGreaterThan(0);

    const missing = schemaFiles.filter(
      (file) => !configText.includes(`./src/db/schema/${file}`),
    );
    expect(missing).toEqual([]);
  });
});
