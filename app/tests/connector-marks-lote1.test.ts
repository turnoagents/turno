import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { connectorMarkId } from "@/lib/connectors/marks";
import { vendoredMarkFor } from "./vendored-marks";

/**
 * Batch one of the Connections catalogue (12/11/2026): every connector draws its own mark. The keys
 * are the slugs with `-mcp`, which resolve to the slug's file. Copied here so the app test does not
 * import the server.
 */
const LOTE_1 = [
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

test("every batch-one connector key resolves to its slug's mark", () => {
  for (const slug of LOTE_1) {
    expect(connectorMarkId(`${slug}-mcp`)).toBe(slug);
    expect(vendoredMarkFor(slug)).not.toBeNull();
  }
});

test("batch-one marks are drawn from their own file, with a title for the linter", () => {
  for (const slug of LOTE_1) {
    const svg = readFileSync(
      new URL(`../../shared/marks/${slug}.svg`, import.meta.url),
      "utf-8",
    );
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain("<title>");
  }
});
