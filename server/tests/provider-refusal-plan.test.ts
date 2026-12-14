import { describe, expect, test } from "bun:test";
import {
  readRefusal,
  refusalCode,
  refusalSentence,
} from "../src/agents/provider-refusal";

/**
 * A MODEL OUTSIDE THE ACCOUNT'S PLAN (#379, R03).
 *
 * THE COMPLAINT. Choosing GPT-6 Astra on a CommandCode account that does not include it answered
 * "Provedor: Your model provider. O provedor de IA está indisponível ou sobrecarregado agora. Tente
 * de novo em alguns minutos." Three things were wrong with that: it named the provider as unknown
 * text in the middle of a Portuguese sentence, it treated a plan refusal as an outage, and it told
 * the person to try again — which can never work, because the refusal is about what the account
 * bought, not about a moment.
 *
 * The provider's body is real: CommandCode answers 403 `permission_error` with
 * "MODEL_NOT_IN_PLAN: GPT-6 Astra available in Provider and above plans or extra on demand usage".
 */

const PLAN_BODY =
  '{"error":{"type":"permission_error","message":"MODEL_NOT_IN_PLAN: GPT-6 Astra available in Provider and above plans or extra on demand usage"}}';

function planRefusal() {
  return Object.assign(new Error(PLAN_BODY), {
    statusCode: 403,
    responseBody: PLAN_BODY,
  });
}

describe("a plan refusal is its own kind, not an outage and not a missing model", () => {
  test("the model never in the plan is read as a plan refusal", () => {
    expect(readRefusal(planRefusal())?.kind).toBe("plan");
  });

  test("the sentence says the model is outside the plan and never says to try again", () => {
    const refusal = readRefusal(planRefusal());
    if (!refusal) throw new Error("expected a refusal");
    const sentence = refusalSentence(refusal, {
      provider: "CommandCode",
      signIn: false,
    });

    expect(sentence).toContain("isn't in this account's plan");
    expect(sentence).toContain("Choose another model");
    // The wrong advice the report was about. A retry on the same model fails the same way.
    expect(sentence.toLowerCase()).not.toContain("try again");
    expect(sentence.toLowerCase()).not.toContain("try de novo");
    // The provider's own words do not leak into the sentence; they go to the log.
    expect(sentence).not.toContain("MODEL_NOT_IN_PLAN");
  });

  test("its stable code is its own, so the app translates it instead of the outage one", () => {
    const refusal = readRefusal(planRefusal());
    if (!refusal) throw new Error("expected a refusal");
    expect(refusalCode(refusal, { signIn: false })).toBe(
      "provider_model_not_in_plan",
    );
    // The outage and the unknown-model paths keep their own answers.
    const down = Object.assign(new Error("503 Service Unavailable"), {
      statusCode: 503,
      responseBody: "503 Service Unavailable",
    });
    expect(readRefusal(down)?.kind).toBe("provider_down");
    expect(refusalCode(readRefusal(down)!, { signIn: false })).toBe(
      "provider_unavailable",
    );
  });

  test("a real missing model is still a model refusal, not a plan one", () => {
    const body =
      '{"error":{"type":"not_found_error","message":"model_not_found: gpt-9 does not exist"}}';
    const error = Object.assign(new Error(body), {
      statusCode: 404,
      responseBody: body,
    });
    expect(readRefusal(error)?.kind).toBe("model");
  });
});
