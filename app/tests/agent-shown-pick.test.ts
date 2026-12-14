import { describe, expect, test } from "bun:test";
import { agentShownPick } from "@/lib/models/effort";
import type { ModelCatalogue } from "@/lib/models/queries";

/*
 * #558b: without a conversation pick, the chip must name the model the server tries first. An
 * unserved plan is substituted by the catalogue default, and the conversation's old pick is not
 * used while the agent is on a plan (#370).
 */
describe("the chip while the agent has a plan of its own (#558b)", () => {
  test("an unserved plan shows the default the server substitutes, not the conversation's pick", () => {
    const catalogue = {
      default: "deepseek/deepseek-v4.1-flash",
      models: [
        {
          id: "claude-haiku-5-5",
          provider: "anthropic",
          account: { id: "api-1" },
        },
        {
          id: "deepseek/deepseek-v4.1-flash",
          provider: "commandcode",
          account: { id: "cc-1" },
        },
      ],
    } as unknown as ModelCatalogue;

    expect(
      agentShownPick(
        { provider: "claude-code", model: "claude-haiku-5-5" },
        catalogue,
        { model: "gpt-6-astra", effort: null, accountId: "old-1" },
      ),
    ).toEqual({
      model: "deepseek/deepseek-v4.1-flash",
      effort: null,
      accountId: "cc-1",
    });
  });

  test("a plan the catalogue serves is still the model the chip names", () => {
    const catalogue = {
      default: "deepseek/deepseek-v4.1-flash",
      models: [
        {
          id: "claude-haiku-5-5",
          provider: "claude-code",
          account: { id: "plan-1" },
        },
      ],
    } as unknown as ModelCatalogue;

    expect(
      agentShownPick(
        {
          provider: "claude-code",
          model: "claude-haiku-5-5",
          accountId: "plan-1",
        },
        catalogue,
        undefined,
      ),
    ).toEqual({
      model: "claude-haiku-5-5",
      effort: null,
      accountId: "plan-1",
    });
  });

  test("with no plan, the conversation's pick is what shows", () => {
    const conversation = {
      model: "gpt-6-astra",
      effort: null,
      accountId: "acc-1",
    };
    expect(agentShownPick(null, {} as ModelCatalogue, conversation)).toEqual(
      conversation,
    );
  });
});
