import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { connectorMarkId } from "@/lib/connectors/marks";
import { vendoredMarkFor } from "./vendored-marks";

/** Batch two of the Connections catalogue: each connector's key resolves to its slug's mark. */
const LOTE_2 = [
  "smartlead",
  "gojiberry",
  "dealroom",
  "harmonic",
  "bird",
  "dataforseo",
  "searchatlas",
  "seranking",
  "windsor",
  "adspirer",
  "helium10",
  "vidiq",
  "mixpanel",
  "amplitude",
  "northbeam",
  "profound",
  "scrapecreators",
  "lark",
  "roam",
  "raindrop",
  "typeform",
  "restream",
  "kajabi",
  "whop",
  "spacefast",
  "wpvibe",
  "knowify",
  "servicem8",
  "extend",
  "deepledger",
  "browserless",
  "apify",
  "tavily",
  "you",
  "higgsfield",
  "fal",
  "magnific",
  "magicpatterns",
  "mobbin",
  "openart",
  "opusclip",
  "picsart",
  "riverside",
  "videogen",
  "godaddy",
  "prisma",
  "railway",
  "digitalocean",
  "runpod",
  "sanity",
  "datadog",
  "postman",
  "betterstack",
  "workos",
  "clerk",
  "convex",
  "lovable",
];

test("every batch-two connector key resolves to its slug's mark", () => {
  for (const slug of LOTE_2) {
    expect(connectorMarkId(`${slug}-mcp`)).toBe(slug);
    expect(vendoredMarkFor(slug)).not.toBeNull();
  }
});

test("batch-two marks are drawn from their own file, with a title for the linter", () => {
  for (const slug of LOTE_2) {
    const svg = readFileSync(
      new URL(`../../shared/marks/${slug}.svg`, import.meta.url),
      "utf-8",
    );
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain("<title>");
  }
});
