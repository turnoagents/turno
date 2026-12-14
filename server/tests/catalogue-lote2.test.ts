import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  CATALOGUE,
  catalogueEntry,
  classifyTool,
  hostAdmissible,
  requiresApprovalFor,
  resolveServerUrl,
} from "../src/plugins/catalogue";

/**
 * Batch two of the Connections catalogue (12/11/2026), with the same rules as batch one: a vendor's
 * own server, probed without a login, keyed by its slug with `-mcp`, untested until somebody connects
 * it, its writes asking first, and its summary and category translated in pt-BR.json.
 */

const LOTE_2_SLUGS = [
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

const LOTE_2_CHAVES = LOTE_2_SLUGS.map((slug) => `${slug}-mcp`);

const lote2 = () =>
  CATALOGUE.filter((entry) => LOTE_2_CHAVES.includes(entry.key));

test("batch two adds every probed connector under its slug with -mcp", () => {
  expect(lote2().length).toBe(LOTE_2_CHAVES.length);
  for (const slug of LOTE_2_SLUGS) {
    expect(catalogueEntry(slug)).toBeNull();
    expect(resolveServerUrl(slug)).toBeNull();
  }
});

test("every batch-two OAuth entry registers its own client and asks for no scope it has not read", () => {
  for (const entry of lote2()) {
    if (entry.auth.kind === "none") continue;
    expect(entry.auth.kind).toBe("user-oauth");
    if (entry.auth.kind !== "user-oauth") continue;
    expect(entry.auth.clientRegistration).toBe("dynamic");
    expect(entry.auth.scopes.length).toBe(0);
    for (const url of [
      entry.auth.authorizationUrl,
      entry.auth.tokenUrl,
      entry.auth.registrationUrl,
      entry.auth.revokeUrl,
    ]) {
      if (url) expect(url.startsWith("https://")).toBe(true);
    }
  }
});

test("every batch-two address is pinned over https and admits only itself", () => {
  for (const entry of lote2()) {
    expect(entry.host?.startsWith("https://")).toBe(true);
    expect(resolveServerUrl(entry.key)?.url).toBe(
      `${entry.host}${entry.path === "/" ? "" : entry.path}`,
    );
    expect(hostAdmissible(entry, `${entry.host}.evil.example`)).toBe(false);
  }
});

test("every tool a batch-two server offers is a write until reviewed, and writes ask first", () => {
  for (const entry of lote2()) {
    expect(entry.readTools).toEqual([]);
    expect(entry.untested).toBe(true);
    expect(classifyTool(entry, "list_things", true, "read")).toBe("write");
    expect(requiresApprovalFor(entry, "write")).toBe(true);
    expect(requiresApprovalFor(entry, "read")).toBe(false);
  }
});

test("every batch-two summary and category is translated in pt-BR.json", () => {
  const pt = JSON.parse(
    readFileSync(
      new URL("../../app/src/i18n/locales/pt-BR.json", import.meta.url),
      "utf-8",
    ),
  ) as Record<string, string>;
  for (const entry of lote2()) {
    expect(pt[entry.summary]).toBeString();
    expect(pt[entry.category ?? ""]).toBeString();
  }
});
