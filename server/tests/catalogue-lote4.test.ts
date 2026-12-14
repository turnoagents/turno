import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  CATALOGUE,
  type CatalogueEntry,
  catalogueEntry,
  classifyTool,
  requiresApprovalFor,
  resolveServerUrl,
} from "../src/plugins/catalogue";

/**
 * Batch four of the Connections catalogue (12/11/2026): the connectors that take a client secret.
 * Nothing registers itself. An administrator registers the client at the vendor and pastes it in,
 * as Google's entry does, so each entry names its scopes. Those scopes come from the vendor's own
 * published list, and a read-only entry is marked so only when every scope it asks for reads.
 */

const LOTE_4_SLUGS = [
  "salesloft",
  "lusha",
  "zoominfo",
  "pandadoc",
  "pennylane",
  "miro",
  "supabase",
  "gitlab",
  "coda",
];
const LOTE_4_CHAVES = LOTE_4_SLUGS.map((slug) => `${slug}-mcp`);
const LEITURA = ["salesloft", "pandadoc", "pennylane", "miro", "supabase"];

const lote4 = (): CatalogueEntry[] =>
  CATALOGUE.filter((entry) => LOTE_4_CHAVES.includes(entry.key));

describe("batch four: connectors whose client an administrator registers", () => {
  test("adds the nine, each under its slug with -mcp, none under the plain slug", () => {
    expect(lote4().length).toBe(LOTE_4_CHAVES.length);
    for (const slug of LOTE_4_SLUGS) {
      expect(catalogueEntry(slug)).toBeNull();
      expect(resolveServerUrl(slug)).toBeNull();
    }
  });

  test("no batch-four entry registers its own client; the administrator does", () => {
    for (const entry of lote4()) {
      expect(entry.auth.kind).toBe("user-oauth");
      if (entry.auth.kind !== "user-oauth") continue;
      expect(entry.auth.clientRegistration).toBeUndefined();
      expect(entry.auth.registrationUrl).toBeUndefined();
    }
  });

  test("every entry names at least one scope, and every endpoint is https", () => {
    for (const entry of lote4()) {
      if (entry.auth.kind !== "user-oauth") continue;
      expect(entry.auth.scopes.length).toBeGreaterThan(0);
      for (const url of [
        entry.auth.authorizationUrl,
        entry.auth.tokenUrl,
        entry.auth.revokeUrl,
      ]) {
        if (url) expect(url.startsWith("https://")).toBe(true);
      }
    }
  });

  test("the token method is basic only where the vendor accepts it, and read-only only where every scope reads", () => {
    for (const entry of lote4()) {
      if (entry.auth.kind !== "user-oauth") continue;
      const slug = entry.key.replace(/-mcp$/, "");
      if (entry.auth.tokenAuthMethod !== undefined) {
        expect(entry.auth.tokenAuthMethod).toBe("client_secret_basic");
      }
      if (LEITURA.includes(slug)) {
        expect(entry.readOnly).toBe(true);
        for (const scope of entry.auth.scopes) {
          expect(scope === "openid" || /read$|:read$/.test(scope)).toBe(true);
        }
      } else {
        expect(entry.readOnly).toBeUndefined();
      }
    }
  });

  test("secrets:read and the vendor's write scopes are not asked for", () => {
    const supabase = catalogueEntry("supabase-mcp");
    expect(
      supabase?.auth.kind === "user-oauth" && supabase.auth.scopes,
    ).not.toContain("secrets:read");
    const salesloft = catalogueEntry("salesloft-mcp");
    expect(
      salesloft?.auth.kind === "user-oauth" && salesloft.auth.scopes,
    ).not.toContain("ai_feedback:write");
  });

  test("every batch-four entry is untested, and its writes ask before they run", () => {
    for (const entry of lote4()) {
      expect(entry.untested).toBe(true);
      expect(requiresApprovalFor(entry, "write")).toBe(true);
      expect(classifyTool(entry, "list_things", true, "read")).toBe("write");
      expect(entry.readTools).toEqual([]);
    }
  });

  test("every batch-four summary and category is translated in pt-BR.json", () => {
    const pt = JSON.parse(
      readFileSync(
        new URL("../../app/src/i18n/locales/pt-BR.json", import.meta.url),
        "utf-8",
      ),
    ) as Record<string, string>;
    for (const entry of lote4()) {
      expect(pt[entry.summary]).toBeString();
      expect(pt[entry.category ?? ""]).toBeString();
    }
  });
});
