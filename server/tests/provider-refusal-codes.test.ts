import { describe, expect, test } from "bun:test";
import {
  REFUSAL_CODES,
  type Refusal,
  type RefusalCode,
  refusalCode,
} from "../src/agents/provider-refusal";

const KINDS: Refusal["kind"][] = [
  "key",
  "billing",
  "rate_limit",
  "model",
  "plan",
  "too_many_tools",
  "too_long",
  "too_large",
  "provider_down",
  "other",
];

describe("the stable refusal codes", () => {
  test("every refusal kind maps to a code in the published list, and every code is reachable", () => {
    const provider = { provider: "OpenAI", signIn: false };
    const produced = new Set<RefusalCode>();
    for (const kind of KINDS) {
      for (const signIn of [false, true]) {
        const code = refusalCode({ kind, said: "" }, { ...provider, signIn });
        expect(REFUSAL_CODES).toContain(code);
        produced.add(code);
      }
    }
    expect([...produced].sort()).toEqual([...REFUSAL_CODES].sort());
  });

  test("a sign-in that the provider refused is its own code, a key's refusal is another", () => {
    expect(
      refusalCode(
        { kind: "key", said: "" },
        { provider: "OpenAI", signIn: true },
      ),
    ).toBe("provider_sign_in_rejected");
    expect(
      refusalCode(
        { kind: "key", said: "" },
        { provider: "OpenAI", signIn: false },
      ),
    ).toBe("provider_key_rejected");
  });

  test("the codes are snake case and the list has no duplicates", () => {
    expect(new Set(REFUSAL_CODES).size).toBe(REFUSAL_CODES.length);
    for (const code of REFUSAL_CODES) expect(code).toMatch(/^[a-z][a-z_]+$/);
  });
});
