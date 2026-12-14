/**
 * The four assertions from the old 42/45 attack suites that documented the previous defects, now
 * flipped to the behaviour delivery 54 promised. Their passing is the regression check that the
 * old P1/P2/P3 are actually fixed.
 */
import { describe, expect, test } from "bun:test";
import { createGoalGapController } from "../src/channels/goal-gaps";
import { createPersonalLearningRoutes } from "../src/learning/sharing-routes";

const NAME = "daily-inbox";
const PRIVATE = [
  "Contact me at alice.silva@example.com or +55 11 98888-7777.",
  "The staging database is postgres://admin:s3cret@db.internal.example/app.",
].join("\n");

function skillRoute(options: {
  skillOf?: unknown;
  onSet?: (options: unknown) => void;
}) {
  return createPersonalLearningRoutes(
    {
      store: {
        read: async () => ({ mode: "personal", openSkills: [] }),
        setSkillOpen: async (_userId, _name, _open, setOptions) => {
          options.onSet?.(setOptions);
          return true;
        },
      },
      approvals: { get: async () => null },
      skillsOf: async () => ({
        skills: [{ name: NAME, description: "Triages the inbox." }],
      }),
      ...(options.skillOf === undefined ? {} : { skillOf: options.skillOf }),
      invalidate: () => {},
      sharingAllowed: async () => true,
      settings: {},
      scopesFor: async () => [],
    } as never,
    async (context, next) => {
      context.set("actor", {
        id: "sentinel-54",
        email: "sentinel-54@example.test",
        role: "admin",
      });
      await next();
    },
  );
}

async function put(route: ReturnType<typeof skillRoute>, body: unknown) {
  return route.request(`/skills/${NAME}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("the old #795 P1/P2 now behave", () => {
  test("without a reader, or with a reader that fails, the open is 503 and nothing is written", async () => {
    for (const skillOf of [
      undefined,
      async () => {
        throw new Error("learning runtime unavailable");
      },
    ]) {
      let written = 0;
      const route = skillRoute({
        skillOf,
        onSet: () => {
          written += 1;
        },
      });
      const response = await put(route, { open: true });
      expect(response.status).toBe(503);
      expect(written).toBe(0);
    }
  });

  test("clean writes the cleaned body and its digest, not only the open flag", async () => {
    let captured:
      | { sharedBody?: string | null; sourceDigest?: string | null }
      | undefined;
    const route = skillRoute({
      skillOf: async () => ({
        name: NAME,
        description: "Triages the inbox.",
        files: [{ path: "SKILL.md", text: PRIVATE }],
      }),
      onSet: (options) => {
        captured = options as typeof captured;
      },
    });
    const response = await put(route, { open: true, confirm: "clean" });
    expect(response.status).toBe(200);
    expect(captured?.sharedBody ?? "").not.toContain("alice.silva@example.com");
    expect(captured?.sharedBody ?? "").not.toContain("s3cret");
    expect(captured?.sourceDigest).toBeTruthy();
  });
});

describe("the old #704 P3 now behave", () => {
  test("a higher default or a per-thread budget cannot raise the cap above 2", () => {
    const controller = createGoalGapController({ defaultMaxContinuations: 5 });
    expect(controller.getState("t").maxContinuations).toBe(2);
    controller.setBudget("t", { maxContinuations: 9 });
    expect(controller.getState("t").maxContinuations).toBe(2);
  });

  test("exactly at the token budget stops instead of allowing one more turn", () => {
    const controller = createGoalGapController({ defaultTokenBudget: 100 });
    const result = controller.evaluateTurn({
      channelId: "c",
      threadId: "t",
      block: { falta: ["a", "b"], falhou: [], assumiSemChecar: [] },
      tokensUsed: 100,
    });
    expect(result.shouldContinue).toBe(false);
    expect(result.stopReason).toBe("budget_exceeded");
  });
});
