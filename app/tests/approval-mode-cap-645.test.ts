import { expect, test } from "bun:test";
import {
  type ApprovalInboxData,
  approvalMode,
  modeWithinCap,
} from "@/lib/approvals";

/**
 * #645: the team's ceiling wins over the person's and the agent's choice, and the screen must show
 * the mode that will actually run, not the wider one that was stored.
 */
test("the cap is a ceiling, in both directions", () => {
  expect(modeWithinCap("full", "auto")).toBe("auto");
  expect(modeWithinCap("full", "manual")).toBe("manual");
  expect(modeWithinCap("auto", "manual")).toBe("manual");
  expect(modeWithinCap("manual", "full")).toBe("manual");
  expect(modeWithinCap("full", undefined)).toBe("full");
});

test("an agent's Full access is shown as the team's cap", () => {
  const inbox = {
    preferences: { mode: "auto", agentModes: { pixel: "full" } },
    team: { modeCap: "auto" },
  } as unknown as ApprovalInboxData;
  expect(approvalMode(inbox, "pixel")).toBe("auto");
  expect(approvalMode(inbox, "other")).toBe("auto");

  const manual = { ...inbox, team: { ...inbox.team, modeCap: "manual" } };
  expect(approvalMode(manual as ApprovalInboxData, "pixel")).toBe("manual");
});
