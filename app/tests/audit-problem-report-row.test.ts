import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type AuditEvent, whatText } from "@/components/audit/audit-cells";
import i18n from "@/i18n";

/*
 * #799: a problem an unattended run reported reaches the Activity/Audit list with its own label and
 * the masked sentence, in both languages. The whole text stays in the payload; the row cuts it.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterAll(() => GlobalRegistrator.unregister());

function report(text: string): AuditEvent {
  return {
    id: "report-1",
    actorUserId: "dev",
    initiatorKind: "routine",
    initiatorId: "routine-1",
    eventType: "agent.problem_reported",
    targetType: "agent",
    targetId: "personal-assistant",
    payload: { bot: "personal-assistant", text },
    createdAt: "2026-12-09T12:00:00Z",
  };
}

test("the report reads as its label plus the sentence, in English and pt-BR", async () => {
  const event = report("Jira search tool timed out with HTTP 504");
  expect(whatText(event)).toBe(
    "Report a problem: Jira search tool timed out with HTTP 504",
  );
  await i18n.changeLanguage("pt-BR");
  try {
    expect(whatText(event)).toBe(
      "Relatar um problema: Jira search tool timed out with HTTP 504",
    );
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("a long report stays one row and the label survives", () => {
  const long = "A".repeat(400);
  const drawn = whatText(report(long));
  expect(drawn).toStartWith("Report a problem: ");
  expect(drawn.endsWith("…")).toBe(true);
  expect(drawn.length).toBeLessThanOrEqual(140);
});

test("a report without text still reads as its label", () => {
  expect(whatText(report("   "))).toBe("Report a problem");
});
