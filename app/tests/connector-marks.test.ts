import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { connectorMarkId } from "@/lib/connectors/marks";
import { vendoredMarkFor } from "./vendored-marks";

/** The vendored connector marks, and the keys the app reaches them by. */
test("brokered server keys resolve to the app's mark", () => {
  expect(connectorMarkId("composio-gmail")).toBe("gmail");
  expect(connectorMarkId("arcade-Gmail")).toBe("gmail");
  expect(connectorMarkId("composio-slack")).toBe("slack");
  expect(connectorMarkId("composio-googlecalendar")).toBe("google-calendar");
  expect(connectorMarkId("microsoftteams")).toBe("microsoft-teams");
  expect(connectorMarkId("composio-whatsapp")).toBe("whatsapp");
  expect(connectorMarkId("composio-telegram")).toBe("telegram");
  expect(connectorMarkId("google_drive")).toBe("google-drive");
});

test("a server with no vendored mark resolves to nothing", () => {
  expect(connectorMarkId("composio-mystery")).toBeNull();
  expect(connectorMarkId("")).toBeNull();
  expect(connectorMarkId(null)).toBeNull();
  expect(vendoredMarkFor(connectorMarkId("composio-mystery"))).toBeNull();
});

test("the files are there for every mapped app", () => {
  for (const id of [
    "airtable",
    "asana",
    "confluence",
    "discord",
    "dropbox",
    "figma",
    "exa",
    "firecrawl",
    "parallel",
    "gmail",
    "github",
    "google-calendar",
    "google-docs",
    "google-drive",
    "google-sheets",
    "google-slides",
    "hubspot",
    "jira",
    "linear",
    "microsoft-outlook",
    "microsoft-teams",
    "notion",
    "salesforce",
    "slack",
    "stripe",
    "telegram",
    "trello",
    "whatsapp",
  ]) {
    expect(vendoredMarkFor(id)).not.toBeNull();
  }
});

test("the drawing carries the brand colour, not a monochrome placeholder", () => {
  const mark = (id: string) =>
    readFileSync(
      new URL(`../../shared/marks/${id}.svg`, import.meta.url),
      "utf-8",
    );
  expect(mark("gmail")).toContain('fill="#EA4335"');
  // Slack, Google Drive and WhatsApp are each owner's own multi-colour artwork (see shared/marks/README.md).
  expect(mark("slack")).toContain('fill="#E01E5A"');
  expect(mark("google-drive")).toContain('fill="#00ac47"');
  expect(mark("whatsapp")).toContain('fill="#25d366"');
  // Teams: Microsoft's own colour artwork, gradients and all, not a one-colour glyph.
  expect(mark("microsoft-teams")).toContain("linearGradient");
  expect(mark("notion")).toContain('fill="#000000"');
});
