import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { connectorMarkId } from "@/lib/connectors/marks";
import { vendoredMarkFor } from "./vendored-marks";

/** Batch 3 of the Connections catalogue: each connector's key resolves to its slug's mark. */
const LOTE_3 = [
  "context7",
  "huggingface",
  "21st",
  "agentmail",
  "aleph",
  "artie",
  "base44",
  "brightdata",
  "buildkite",
  "clarify",
  "deepwiki",
  "floot",
  "grafana",
  "hex",
  "incidentio",
  "launchdarkly",
  "speko",
  "statsig",
  "superme",
  "svelte",
  "tinyfish",
  "twilio-docs",
];

test("every batch-two connector key resolves to its slug's mark", () => {
  for (const slug of LOTE_3) {
    expect(connectorMarkId(`${slug}-mcp`)).toBe(slug);
    expect(vendoredMarkFor(slug)).not.toBeNull();
  }
});

test("batch-two marks are drawn from their own file, with a title for the linter", () => {
  for (const slug of LOTE_3) {
    const svg = readFileSync(
      new URL(`../../shared/marks/${slug}.svg`, import.meta.url),
      "utf-8",
    );
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain("<title>");
  }
});
