import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { connectorMarkId } from "@/lib/connectors/marks";
import { vendoredMarkFor } from "./vendored-marks";

/**
 * #293, lote 10: SharePoint and OneDrive draw Microsoft's own marks, vendored from Wikimedia Commons
 * the way Teams and Microsoft 365 are (see `shared/marks/README.md`). Every spelling a connector key
 * arrives in resolves to the one file.
 */
test("SharePoint and OneDrive keys resolve to their vendored marks", () => {
  for (const key of [
    "sharepoint",
    "microsoft-sharepoint",
    "microsoft_sharepoint",
    "SharePoint",
    "composio-sharepoint",
    "arcade-SharePoint",
  ]) {
    expect(connectorMarkId(key), key).toBe("microsoft-sharepoint");
  }
  for (const key of [
    "onedrive",
    "microsoft-onedrive",
    "microsoft_onedrive",
    "OneDrive",
    "composio-onedrive",
  ]) {
    expect(connectorMarkId(key), key).toBe("microsoft-onedrive");
  }
  expect(vendoredMarkFor("microsoft-sharepoint")).not.toBeNull();
  expect(vendoredMarkFor("microsoft-onedrive")).not.toBeNull();
});

test("the two files are Microsoft's artwork in the Teams format: a title, 1em sizing, nothing executable", () => {
  for (const [file, title] of [
    ["microsoft-sharepoint", "Microsoft SharePoint"],
    ["microsoft-onedrive", "Microsoft OneDrive"],
  ] as const) {
    const svg = readFileSync(
      new URL(`../../shared/marks/${file}.svg`, import.meta.url),
      "utf8",
    );
    expect(svg.startsWith('<svg height="1em"'), file).toBe(true);
    expect(svg, file).toContain(`<title>${title}</title>`);
    expect(svg, file).not.toMatch(
      /<script|foreignObject|onload=|<image|javascript:|href="https?:/i,
    );
  }
});

test("the README names where each file came from and how to remove it", () => {
  const readme = readFileSync(
    new URL("../../shared/marks/README.md", import.meta.url),
    "utf8",
  );
  for (const [file, link] of [
    [
      "microsoft-sharepoint",
      "https://commons.wikimedia.org/wiki/File:Microsoft_Office_SharePoint_(2025%E2%80%93present).svg",
    ],
    [
      "microsoft-onedrive",
      "https://commons.wikimedia.org/wiki/File:Microsoft_OneDrive_Icon_(2025_-_present).svg",
    ],
  ] as const) {
    const row = readme
      .split("\n")
      .find((l) => l.startsWith(`| \`${file}.svg\``));
    expect(row, file).toBeDefined();
    expect(row, file).toContain(link);
    expect(row, file).toContain(`delete this file and the \`${file}\` entries`);
  }
});
