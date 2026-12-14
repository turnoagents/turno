/**
 * #458, point 1: the model picker's choice is the agent's, for any account.
 *
 * THE WINDOW SAYS SO AND PEOPLE READ IT THAT WAY. "Escolher um muda o modelo deste agente" is the
 * picker's own sentence, but outside a Claude plan the choice was saved on the conversation only. A
 * person chose a model, left the chat, came back — which opens a new conversation — and saw the
 * catalogue default again. The choice looked forgotten, which is the issue's title.
 *
 * This reads the handler rather than driving the whole chat: the behaviour is which request the pick
 * makes, and a rendered test of the composer would fail for reasons that are not this one. The rule
 * held here is exact: every non-plan pick PATCHes the agent's routing, and also saves the
 * conversation's pick so an existing conversation keeps its explicit override.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(
  join(import.meta.dir, "../src/components/channels/channel-chat.tsx"),
  "utf8",
);

/** The `chooseModel` handler, from its declaration to the next `};` that closes it. */
function handler(): string {
  const start = source.indexOf("const chooseModel = (pick: ModelPick) => {");
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf("\n  };", start);
  return source.slice(start, end);
}

describe("the model picker changes the agent (#458)", () => {
  test("a pick off a plan saves on the agent, not only on the conversation", () => {
    const body = handler();
    // The non-plan branch is the one before the `claude-code` return.
    const offPlan = body.slice(0, body.indexOf('provider: "claude-code"'));
    expect(offPlan).toContain("agentRouting.mutate");
    expect(offPlan).toContain("agentId: runtimeAgentId");
    expect(offPlan).toContain("model: pick.model");
    // And the conversation keeps its own pick, so an explicit override is not lost.
    expect(offPlan).toContain("runModel.choose(pick)");
  });

  test("the pick is saved for any account, not only when the agent was on a plan", () => {
    const body = handler();
    const offPlan = body.slice(0, body.indexOf('provider: "claude-code"'));
    /*
     * The old code guarded the save with `if (agentPlan && option)`: the agent only took the pick
     * when it was coming off a Claude plan. A CommandCode pick therefore never reached the agent.
     */
    expect(offPlan).not.toContain("agentPlan &&");
    expect(offPlan).toContain("if (option && mayEditAgent)");
  });

  test("only somebody who may edit the Bot writes to it, and no error is shown otherwise", () => {
    const body = handler();
    const offPlan = body.slice(0, body.indexOf('provider: "claude-code"'));
    /*
     * THE 403 THE CEO'S PEOPLE SAW. A person on a shared server, and the deployment's own Bot, may
     * use a Bot they do not own: `PATCH /api/agents/:id` refuses them, and the toast read "Não deu
     * para trocar o modelo deste agente" on every pick although the conversation had saved. The
     * gate is the server's own authorization fact, not a guess about the role.
     */
    expect(offPlan).toContain("agentDetail.data?.canManage === true");
    // The conversation still takes the pick, and nothing complains.
    expect(offPlan).toContain("runModel.choose(pick)");
    // The toast exists only on a real failure of a request that was allowed to run.
    expect(offPlan).not.toContain("if (!mayEditAgent)");
  });
});
