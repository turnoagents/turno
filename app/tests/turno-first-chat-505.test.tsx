import { describe, expect, test } from "bun:test";
import { navigationSections } from "@/components/frame/workspace-nav";
import {
  buildApprovalsPillReply,
  buildTeamPillReply,
  buildTurnoFirstMessage,
  buildWhatCanIDoReply,
  hasSeenTurnoWelcome,
  markTurnoWelcomeSeen,
} from "@/components/starter-tour/turno-welcome";
import { filterGrantableApps, pickUnusedFeltSeed } from "@/lib/agents/proposal";
import { isTourStep, STEP_NUMBER, TOUR_STEPS } from "@/lib/first-run/areas";
import { stepForNumber } from "@/routes/_authed/onboarding";

const identityT = (key: string, params?: Record<string, unknown>) => {
  if (!params) return key;
  let out = key;
  for (const [k, v] of Object.entries(params)) {
    out = out.replaceAll(`{{${k}}}`, String(v));
  }
  return out;
};

describe("tour final step & retired onboarding steps (#505, #809)", () => {
  test("about is the last step of TOUR_STEPS after alerts", () => {
    expect(TOUR_STEPS.at(-1)).toBe("about");
    expect(TOUR_STEPS.at(-2)).toBe("alerts");
    expect(isTourStep("about")).toBe(true);
  });

  test("retired guided step numbers remain reserved and route out of the tour", () => {
    expect(STEP_NUMBER.area).toBe(7);
    expect(STEP_NUMBER.goals).toBe(8);
    expect(STEP_NUMBER.turno).toBe(9);
    expect(STEP_NUMBER.done).toBe(16);

    for (const n of [1, 2, 4, 5, 6, 7, 8, 9, 16]) {
      const resolved = stepForNumber(n);
      expect(resolved).not.toBeNull();
      expect(isTourStep(resolved!)).toBe(false);
    }
  });
});

describe("Turno first message & quick-start pills (#505, #809)", () => {
  test("first message appears once per user when tracked via welcome seen helper", () => {
    const store = new Map<string, string>();
    const prev = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    });
    try {
      expect(hasSeenTurnoWelcome("u-128")).toBe(false);
      markTurnoWelcomeSeen("u-128");
      expect(hasSeenTurnoWelcome("u-128")).toBe(true);
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: prev,
      });
    }
  });

  test("first message changes according to team and business selections", () => {
    const plain = buildTurnoFirstMessage({
      firstName: "Ana",
      about: {
        segment: "personal",
        usage: "solo",
        wantsBusiness: false,
        updatedAt: null,
        centralSyncedAt: null,
      },
      t: identityT,
    });
    expect(plain.lines[0]).toContain("Ana");
    expect(plain.extraParagraphs).toHaveLength(0);

    const teamOnly = buildTurnoFirstMessage({
      firstName: "Ana",
      about: {
        segment: "services",
        usage: "team",
        wantsBusiness: false,
        updatedAt: null,
        centralSyncedAt: null,
      },
      t: identityT,
    });
    expect(teamOnly.extraParagraphs).toHaveLength(1);
    expect(teamOnly.extraParagraphs[0]).toContain("Team plan");

    const both = buildTurnoFirstMessage({
      firstName: "Ana",
      about: {
        segment: "retail",
        usage: "team",
        wantsBusiness: true,
        updatedAt: null,
        centralSyncedAt: null,
      },
      t: identityT,
    });
    expect(both.extraParagraphs).toHaveLength(2);
    expect(both.extraParagraphs[1]).toContain("Business");
  });

  test("What can I do in Turno lists every real sidebar tab from workspace-nav", () => {
    const reply = buildWhatCanIDoReply(identityT);
    const tabs = navigationSections(identityT, () => undefined).flatMap((s) =>
      s.entries.map((e) => e.label),
    );
    expect(tabs.length).toBeGreaterThan(0);
    for (const label of tabs) {
      expect(reply).toContain(`**${label}**`);
    }
  });

  test("Build my team asks before proposing, proposes one agent at a time, and adapts examples to segment", () => {
    const retailPt = buildTeamPillReply("retail", "pt-BR", identityT);
    expect(retailPt).toContain("one agent at a time");
    expect(retailPt).toContain("estoque e o caixa da loja");

    const healthEn = buildTeamPillReply("health", "en", identityT);
    expect(healthEn).toContain("clinic schedule");
    expect(healthEn).toContain("Nothing is created without your OK");
  });

  test("How do approvals work uses real mode labels and Always allow for this agent", () => {
    const reply = buildApprovalsPillReply(identityT);
    expect(reply).toContain("Manual");
    expect(reply).toContain("Auto");
    expect(reply).toContain("Full access");
    expect(reply).toContain("Always allow for this agent");
  });
});

describe("save_bot card helpers: feltro face & connected apps (#505)", () => {
  test("pickUnusedFeltSeed draws feltro:NNN not in use and never uses turno2/turno3", () => {
    const used = new Set(["feltro:001", "feltro:002", "personal-assistant"]);
    const picked = pickUnusedFeltSeed(used, () => 0);
    expect(picked).toBe("feltro:003");
    expect(picked).toMatch(/^feltro:\d{3}$/);
    expect(picked.startsWith("turno2:")).toBe(false);
    expect(picked.startsWith("turno3:")).toBe(false);
  });

  test("filterGrantableApps rejects unconnected apps and keeps only checked connected apps", () => {
    const connected = new Set(["gmail", "github"]);
    expect(
      filterGrantableApps(["gmail", "slack", "github"], connected),
    ).toEqual(["gmail", "github"]);
    // Unchecked apps are never granted.
    expect(filterGrantableApps([], connected)).toEqual([]);
    // Unconnected apps alone yield nothing.
    expect(filterGrantableApps(["slack", "notion"], connected)).toEqual([]);
  });
});
