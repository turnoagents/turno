import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  CATALOGUE,
  type CatalogueEntry,
  catalogueEntry,
  classifyTool,
  hostAdmissible,
  requiresApprovalFor,
  resolveServerUrl,
} from "../src/plugins/catalogue";

/**
 * Batch one of the Connections catalogue (12/11/2026). Each entry is a vendor's own server, probed
 * without a login before it was written. These tests pin what the probe established, what the
 * catalogue promises about every tool those servers offer, and how the batch is named, approved and
 * translated.
 *
 * Nothing here connects to a vendor. Whether a consent screen or a tool behaves as its entry says is
 * the part that is untested, and it stays marked "OAuth não testado" until somebody connects.
 */

/** The slugs of batch one. The catalogue key is the slug with `-mcp`. */
const LOTE_1_SLUGS = [
  "close",
  "attio",
  "folk",
  "affinity",
  "highlevel",
  "instantly",
  "lemlist",
  "apollo",
  "amplemarket",
  "superhuman",
  "fastmail",
  "calendly",
  "fathom",
  "fireflies",
  "otter",
  "granola",
  "fellow",
  "readai",
  "circleback",
  "craft",
  "gitbook",
  "dropbox",
  "evernote",
  "guru",
  "readwise",
  "mem",
  "clickup",
  "todoist",
  "ticktick",
  "basecamp",
  "dart",
  "akiflow",
  "sunsama",
  "trello",
  "atlassian",
  "stripe",
  "square",
  "qonto",
  "ramp",
  "brex",
  "mercury",
  "airwallex",
  "ynab",
  "klaviyo",
  "mailerlite",
  "customerio",
  "omnisend",
  "beehiiv",
  "kit",
  "buffer",
  "metricool",
  "semrush",
  "typefully",
  "meta-ads",
  "intercom",
  "helpscout",
  "pylon",
  "quo",
  "greenhouse",
  "zapier",
  "ifttt",
  "mural",
  "webflow",
  "wix",
  "excalidraw",
  "cloudinary",
  "invideo",
  "hostinger",
  "wordpress",
  "vercel",
  "cloudflare",
  "netlify",
  "sentry",
  "neon",
];

const LOTE_1_CHAVES = LOTE_1_SLUGS.map((slug) => `${slug}-mcp`);

/** The eight whose vendor domain differs from the site, each with the vendor page that cites its address. */
const DOCUMENTADOS: Record<string, { doc: string; cita: string }> = {
  "fellow-mcp": {
    doc: "https://developers.fellow.ai/reference/mcp-server",
    cita: "https://fellow.app/mcp",
  },
  "todoist-mcp": {
    doc: "https://developer.todoist.com/guides/",
    cita: "https://ai.todoist.net/mcp",
  },
  "helpscout-mcp": {
    doc: "https://docs.helpscout.com/article/1779-connect-your-ai-agent-with-help-scout-to-search-conversations-and-pull-reports",
    cita: "https://mcp.helpscout.net/mcp",
  },
  "greenhouse-mcp": {
    doc: "https://support.greenhouse.io/hc/en-us/articles/52096319906971",
    cita: "https://mcp.greenhouse.io/mcp",
  },
  "netlify-mcp": {
    doc: "https://docs.netlify.com/welcome/build-with-ai/netlify-mcp-server/",
    cita: "https://mcp.netlify.com/mcp",
  },
  "sentry-mcp": {
    doc: "https://mcp.sentry.dev/",
    cita: "https://mcp.sentry.dev/mcp",
  },
  "neon-mcp": {
    doc: "https://neon.com/docs/ai/neon-mcp-server",
    cita: "https://mcp.neon.tech/mcp",
  },
  "highlevel-mcp": {
    doc: "https://marketplace.gohighlevel.com/docs/other/mcp",
    cita: "https://services.leadconnectorhq.com/mcp/anthropic/v2",
  },
};

const lote1 = (): CatalogueEntry[] =>
  CATALOGUE.filter((entry) => LOTE_1_CHAVES.includes(entry.key));

describe("batch one of the connections catalogue", () => {
  test("adds every probed connector under its slug with -mcp, each with a group", () => {
    expect(lote1().length).toBe(LOTE_1_CHAVES.length);
    for (const key of LOTE_1_CHAVES) {
      expect(catalogueEntry(key)).not.toBeNull();
    }
    for (const entry of lote1()) {
      expect(entry.category?.length ?? 0).toBeGreaterThan(0);
    }
  });

  test("no batch-one key is a plain slug, so a broker row with that slug cannot collide with it", () => {
    for (const slug of LOTE_1_SLUGS) {
      expect(catalogueEntry(slug)).toBeNull();
      expect(resolveServerUrl(slug)).toBeNull();
    }
  });

  test("keeps the entries that were there before it", () => {
    for (const key of [
      "github-mcp",
      "gmail-mcp",
      "notion",
      "pipedrive",
      "routines",
    ]) {
      expect(catalogueEntry(key)).not.toBeNull();
    }
  });

  test("every OAuth entry registers its own client and asks for no scope it has not read", () => {
    for (const entry of lote1()) {
      if (entry.auth.kind === "none") continue;
      expect(entry.auth.kind).toBe("user-oauth");
      if (entry.auth.kind !== "user-oauth") continue;
      expect(entry.auth.clientRegistration).toBe("dynamic");
      // Dynamic registration is exempt from the non-empty scope rule. No scope is named because none
      // was read: the vendor's consent screen decides what is granted.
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

  test("every server address is pinned over https and admits only itself", () => {
    for (const entry of lote1()) {
      expect(entry.host?.startsWith("https://")).toBe(true);
      const resolved = resolveServerUrl(entry.key);
      expect(resolved).not.toBeNull();
      expect(resolved?.url).toBe(
        `${entry.host}${entry.path === "/" ? "" : entry.path}`,
      );
      expect(hostAdmissible(entry, "https://evil.example")).toBe(false);
      expect(hostAdmissible(entry, `${entry.host}.evil.example`)).toBe(false);
    }
  });

  test("an unnamed read is a write, whatever the vendor recorded about it", () => {
    for (const entry of lote1()) {
      expect(classifyTool(entry, "list_things", true, null)).toBe("write");
      expect(classifyTool(entry, "list_things", true, "read")).toBe("write");
      expect(classifyTool(entry, "list_things", false, "read")).toBe("write");
    }
  });

  test("no batch-one entry reviews a tool as a read or a write yet", () => {
    for (const entry of lote1()) {
      expect(entry.readTools).toEqual([]);
      expect(entry.writeTools).toEqual([]);
      expect(entry.readOnly).toBeUndefined();
    }
  });

  test("every batch-one entry is untested, and its writes ask before they run", () => {
    for (const entry of lote1()) {
      expect(entry.untested).toBe(true);
      expect(requiresApprovalFor(entry, "write")).toBe(true);
      // A read is not asked about this way, so reads keep working without a question each time.
      expect(requiresApprovalFor(entry, "read")).toBe(false);
    }
  });

  test("a connector without the untested mark is not forced to ask, and neither is no connector", () => {
    expect(requiresApprovalFor(catalogueEntry("notion"), "write")).toBe(false);
    expect(requiresApprovalFor(catalogueEntry("pipedrive"), "write")).toBe(
      false,
    );
    expect(requiresApprovalFor(null, "write")).toBe(false);
  });

  test("an open server asks for no credential at all", () => {
    for (const key of ["affinity-mcp", "excalidraw-mcp"]) {
      expect(catalogueEntry(key)?.auth.kind).toBe("none");
    }
  });

  test("the eight whose vendor domain differs from the site cite their address on a vendor page", () => {
    for (const [key, { doc, cita }] of Object.entries(DOCUMENTADOS)) {
      const entry = catalogueEntry(key);
      expect(entry).not.toBeNull();
      expect(entry?.docsUrl).toBe(doc);
      expect(doc.startsWith("https://")).toBe(true);
      expect(entry?.host && cita.startsWith(entry.host)).toBe(true);
    }
  });

  test("every batch-one summary and category is translated in pt-BR.json", () => {
    const pt = JSON.parse(
      readFileSync(
        new URL("../../app/src/i18n/locales/pt-BR.json", import.meta.url),
        "utf-8",
      ),
    ) as Record<string, string>;
    for (const entry of lote1()) {
      expect(pt[entry.summary]).toBeString();
      expect(pt[entry.category ?? ""]).toBeString();
    }
  });
});
