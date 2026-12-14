import { describe, expect, test } from "bun:test";
import { createServerTurnAdmission } from "../src/agents/turn-admission";
import { createPlanGate, PLAN_REQUIRED_MESSAGE } from "../src/billing/gate";
import {
  type BillingProvider,
  createStubBillingProvider,
  suggestPlan,
} from "../src/billing/provider";

function provider(
  status: Awaited<ReturnType<BillingProvider["status"]>>,
): BillingProvider {
  return {
    status: async () => status,
    checkout: async () => ({ state: "not_configured" }),
    portal: async () => ({ state: "not_configured" }),
  };
}

describe("the suggested plan", () => {
  test("solo gets Personal and a team gets Team", () => {
    expect(suggestPlan("solo")).toBe("personal");
    expect(suggestPlan("company")).toBe("team");
  });
});

describe("the paywall gate", () => {
  test("is off when the paywall is not enforced", async () => {
    const gate = createPlanGate({
      cloud: true,
      enforce: false,
      provider: provider("none"),
    });
    expect(await gate("person-1")).toBeNull();
  });

  test("is off outside the cloud even when enforcing", async () => {
    const gate = createPlanGate({
      cloud: false,
      enforce: true,
      provider: provider("none"),
    });
    expect(await gate("person-1")).toBeNull();
  });

  test("blocks a cloud workspace without an active plan", async () => {
    const gate = createPlanGate({
      cloud: true,
      enforce: true,
      provider: provider("none"),
    });
    expect(await gate("person-1")).toBe(PLAN_REQUIRED_MESSAGE);
    expect(
      await createPlanGate({
        cloud: true,
        enforce: true,
        provider: createStubBillingProvider(),
      })("person-1"),
    ).toBe(PLAN_REQUIRED_MESSAGE);
  });

  test("lets an active plan through", async () => {
    const gate = createPlanGate({
      cloud: true,
      enforce: true,
      provider: provider("active"),
    });
    expect(await gate("person-1")).toBeNull();
  });

  test("exempts an administrator even without a plan", async () => {
    const gate = createPlanGate({
      cloud: true,
      enforce: true,
      provider: provider("none"),
      exempt: async (userId) => userId === "owner",
    });
    expect(await gate("owner")).toBeNull();
    expect(await gate("person-1")).toBe(PLAN_REQUIRED_MESSAGE);
  });

  test("a headless turn passes while the gate is off", async () => {
    const admission = createServerTurnAdmission({
      plan: async () => null,
      guard: async ({ signal }) => signal ?? new AbortController().signal,
      refuse: async () => null,
    });
    const signal = new AbortController().signal;
    await expect(
      admission({
        ownerUserId: "person-1",
        agentId: "agent-1",
        threadId: "thread-1",
        signal,
      }),
    ).resolves.toBe(signal);
  });

  test("a billing read that fails fails closed when the gate is on", async () => {
    const gate = createPlanGate({
      cloud: true,
      enforce: true,
      provider: {
        ...provider("none"),
        status: async () => {
          throw new Error("stripe down");
        },
      },
    });
    expect(await gate("person-1")).toBe(PLAN_REQUIRED_MESSAGE);
  });
});
