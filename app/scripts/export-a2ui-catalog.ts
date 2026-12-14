import { LEGACY_UI_CATALOG_IDS } from "@openbot/shared/a2ui-catalog";
import { PRODUCT_UI } from "../src/lib/copilot/a2ui";

/**
 * Export the A2UI catalog the browser actually draws from, so the server validates against the
 * same component schemas. Run `bun app/scripts/export-a2ui-catalog.ts` from the repository root.
 *
 * The JSON is generated, not hand-written: `app/tests/a2ui-catalog.test.ts` regenerates the same
 * shape from `PRODUCT_UI` and fails when the two drift.
 */
const catalog = {
  catalogId: PRODUCT_UI.id,
  catalogIds: Array.from(new Set([PRODUCT_UI.id, ...LEGACY_UI_CATALOG_IDS])),
  targets: [{ id: "chat", kind: "chat" }],
  components: PRODUCT_UI.manifestComponents,
  functions: Object.fromEntries(PRODUCT_UI.functions),
};

await Bun.write(
  new URL("../../shared/a2ui-catalog.json", import.meta.url),
  `${JSON.stringify(catalog, null, 2)}\n`,
);
console.log(
  JSON.stringify({
    status: "exported",
    catalogId: catalog.catalogId,
    components: Object.keys(catalog.components).length,
  }),
);
