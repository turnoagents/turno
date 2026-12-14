import { describe, expect, test } from "bun:test";
import { planShownPick } from "@/lib/models/effort";
import type { ModelCatalogue } from "@/lib/models/queries";

/*
 * #370: while an agent runs on a Claude plan, the picker names the agent's own model. The server
 * answers the run with the plan before any conversation's pick, so the chip must not show that pick.
 */
describe("the picker while the agent is on a Claude plan (#370)", () => {
  test("an agent that is not on a plan leaves the conversation's pick to show", () => {
    expect(planShownPick(undefined)).toBeUndefined();
    expect(planShownPick(null)).toBeUndefined();
  });

  test("the agent's model, effort and account are the ones the picker names", () => {
    expect(
      planShownPick({
        model: "claude-opus-5-5",
        effort: "max",
        accountId: "plan-1",
      }),
    ).toEqual({ model: "claude-opus-5-5", effort: "max", accountId: "plan-1" });
  });

  test("a plan that names no effort or account shows none, not a guess", () => {
    expect(planShownPick({ model: "claude-haiku-4-5" })).toEqual({
      model: "claude-haiku-4-5",
      effort: null,
      accountId: null,
    });
  });

  test("a plan the catalogue does not serve is not named in the chip (#558)", () => {
    const plan = {
      provider: "claude-code",
      model: "claude-sonnet-5-5",
      accountId: "plan-1",
    };
    expect(planShownPick(plan, null)).toBeUndefined();
    expect(
      planShownPick(plan, { models: [] } as unknown as ModelCatalogue),
    ).toBeUndefined();
    expect(
      planShownPick(plan, {
        models: [
          {
            id: "claude-sonnet-5-5",
            provider: "claude-code",
            account: { id: "plan-1" },
            notInPlan: true,
          },
        ],
      } as unknown as ModelCatalogue),
    ).toBeUndefined();
    expect(
      planShownPick(plan, {
        models: [
          {
            id: "claude-sonnet-5-5",
            provider: "claude-code",
            account: { id: "plan-1" },
            notInPlan: false,
          },
        ],
      } as unknown as ModelCatalogue),
    ).toEqual({
      model: "claude-sonnet-5-5",
      effort: null,
      accountId: "plan-1",
    });
  });

  test("a plan pick with no account is refused by the server and not named (#558b)", () => {
    /*
     * Migrated agents carry `{provider:"claude-code", model}` with no accountId. The provisioner
     * refuses that pick and the deployment model answers, so the chip cannot name the plan.
     */
    const plan = {
      provider: "claude-code",
      model: "claude-haiku-5-5",
      accountId: null,
    };
    expect(
      planShownPick(plan, {
        models: [
          {
            id: "claude-haiku-5-5",
            provider: "claude-code",
            account: { id: "plan-1" },
          },
        ],
      } as unknown as ModelCatalogue),
    ).toBeUndefined();
  });

  test("the same id under another provider is not the plan that runs (#558b)", () => {
    /*
     * The production header named Claude Haiku 5.5 while the run started on the CommandCode
     * DeepSeek: the id is listed by an API account too, and the run matches the plan's provider.
     */
    const plan = {
      provider: "claude-code",
      model: "claude-haiku-5-5",
      accountId: null,
    };
    expect(
      planShownPick(plan, {
        models: [
          {
            id: "claude-haiku-5-5",
            provider: "anthropic",
            account: { id: "api-1" },
            notInPlan: false,
          },
          {
            id: "deepseek/deepseek-v4.1-flash",
            provider: "commandcode",
            account: { id: "cc-1" },
          },
        ],
      } as unknown as ModelCatalogue),
    ).toBeUndefined();
  });
});
