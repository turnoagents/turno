import { describe, expect, test } from "bun:test";
import catalog from "../../shared/a2ui-catalog.json";
import { LEGACY_UI_CATALOG_IDS } from "../../shared/a2ui-catalog";
import { PRODUCT_UI } from "../src/lib/copilot/a2ui";

/**
 * The server validates `render_ui` against `shared/a2ui-catalog.json`, and the browser draws with
 * `PRODUCT_UI`. They are the same catalog only while this test passes.
 *
 * Regenerate the JSON with `bun app/scripts/export-a2ui-catalog.ts` when the catalog changes.
 */
describe("the shared A2UI catalog", () => {
  test("is the browser's PRODUCT_UI, component for component", () => {
    expect(catalog.catalogId).toBe(PRODUCT_UI.id);
    expect(catalog.catalogIds).toEqual([
      PRODUCT_UI.id,
      ...LEGACY_UI_CATALOG_IDS,
    ]);
    expect(catalog.components as Record<string, unknown>).toEqual(
      PRODUCT_UI.manifestComponents as Record<string, unknown>,
    );
    expect(catalog.functions as Record<string, unknown>).toEqual(
      Object.fromEntries(PRODUCT_UI.functions) as Record<string, unknown>,
    );
  });

  test("offers the components the acceptance interface uses", () => {
    for (const name of [
      "Table",
      "Form",
      "TextField",
      "Button",
      "Column",
      "Title",
    ])
      expect(catalog.components).toHaveProperty([name]);
  });

  test("omits the components OpenBot does not draw", () => {
    for (const name of ["Map", "Favicon", "LinkCard", "Citation"])
      expect(catalog.components).not.toHaveProperty([name]);
  });
});
