import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { connectorMarkId } from "@/lib/connectors/marks";
import { vendoredMarkFor } from "./vendored-marks";

/**
 * A vendor reached two ways is one brand.
 *
 * Parallel, Exa and Firecrawl each publish a free entry and an `-authenticated` one. The keyed
 * spelling is not a brand of its own, so the row drew the first letter of its title ("P", "E", "F")
 * where the others drew the vendor's artwork. Reported by Atlas in the A8 review.
 */
test("the keyed variant of a vendor draws the vendor's own mark", () => {
  for (const vendor of ["parallel", "exa", "firecrawl"]) {
    expect(connectorMarkId(`${vendor}-authenticated`)).toBe(vendor);
    // The artwork is really vendored, so the row draws it rather than a letter on a technicality.
    expect(
      vendoredMarkFor(connectorMarkId(`${vendor}-authenticated`)),
    ).not.toBeNull();
  }
});

test("an MCP-suffixed connector keeps the brand behind the suffix", () => {
  expect(connectorMarkId("github-mcp")).toBe("github");
  expect(connectorMarkId("gmail-mcp")).toBe("gmail");
  expect(connectorMarkId("notion-mcp")).toBe("notion");
});

test("a variant with no vendored vendor still resolves to nothing, never to a letter", () => {
  // A key nobody vendored artwork for must not be given an invented one.
  expect(connectorMarkId("mystery-authenticated")).toBeNull();
});

test("ZoomInfo draws its own symbol now that the artwork is vendored", () => {
  expect(connectorMarkId("zoominfo-mcp")).toBe("zoominfo");
  expect(vendoredMarkFor(connectorMarkId("zoominfo-mcp"))).not.toBeNull();
});

/**
 * The catalogue's own keys, read from the server source, so a connector added later is checked
 * before it reaches a screen: every entry either draws a vendored mark or is on the small, named
 * list of apps whose owner publishes no artwork we may use.
 */
test("no catalogue app falls back to a letter without being a known exception", () => {
  const source = readFileSync(
    new URL("../../server/src/plugins/catalogue.ts", import.meta.url),
    "utf-8",
  );
  /*
   * THE ONE KNOWN EXCEPTION, with the reason it has no mark: `routines` is not a vendor app at all
   * — it is the deployment's own built-in, and the screen draws the routine glyph. Likewise
   * `email-app-password`: any provider's mailbox, so the screen draws the mail glyph.
   */
  const exceptions = new Set(["routines", "email-app-password"]);
  const missing: string[] = [];
  for (const line of source.split("\n")) {
    const key = /^\s{4}key: "([^"]+)",/.exec(line)?.[1];
    if (!key || exceptions.has(key)) continue;
    /*
     * BOTH HALVES, because a mark id is not the artwork: `VendorMark` resolves the id and then
     * looks for the vendored file, giving the initial when the file is absent. A connector named
     * for a brand this repository never vendored would pass an id-only check and still draw a
     * letter on the screen.
     */
    const mark = connectorMarkId(key) ?? key;
    if (vendoredMarkFor(mark)) continue;
    missing.push(key);
  }
  expect(missing).toEqual([]);
});
