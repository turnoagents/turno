import { describe, expect, test } from "bun:test";
import { readRefusalText } from "../src/agents/provider-refusal";

/**
 * #431 — the Claude harness's error category decides what the words could not.
 *
 * A person signed in with a Claude plan read "Claude turned down the request. Try again, or choose
 * another model if it keeps happening." on ordinary messages while the Claude app worked. Claude
 * Code had said they were at their plan's limit — "You've hit your limit · resets 3pm" — a sentence
 * with no HTTP status, no rate-limit phrase and none of Anthropic's API wording, so `kindOf` put it
 * in `other` and the sentence said "turned down".
 *
 * The harness now sends Claude Code's own category on `metadata.errorCategory`. These tests pin the
 * two things that make that safe: the category decides ONLY when the words said nothing, and every
 * category the harness can send lands on a truthful sentence.
 */

const REFUSED = "OPENBOT_MODEL_REFUSED";

describe("a plan limit that says it resets", () => {
  test("is a rate limit when the harness names the category", () => {
    const refusal = readRefusalText(
      "You've hit your limit · resets 3pm",
      REFUSED,
      "rate_limit",
    );
    expect(refusal?.kind).toBe("rate_limit");
    /*
     * "resets 3pm" is a clock time, and the server's own parser reads "resets in N hours" — it
     * does not turn a wall-clock time into an instant. The sentence then says the limit is used up
     * and that the provider did not say when it comes back, which is honest. What matters here is
     * the KIND: it is a limit, not a refusal.
     */
    expect(refusal?.resetsAtMs).toBeUndefined();
  });

  test("a session limit reads the same way", () => {
    expect(
      readRefusalText(
        "You've hit your session limit · resets 3pm",
        REFUSED,
        "rate_limit",
      )?.kind,
    ).toBe("rate_limit");
  });

  test("a plan limit without a category is recognised by its own words (#609)", () => {
    // Claude Code's own sentence for a plan limit carries no status and no rate-limit phrase, so
    // the old reader filed it under "other" and the fallback never ran. #609 adds the provider's
    // plan-limit words to the classifier; the category is no longer required for this one.
    expect(
      readRefusalText("You've hit your limit · resets 3pm", REFUSED)?.kind,
    ).toBe("rate_limit");
  });
});

describe("a dropped connection", () => {
  test("is the provider being down, not a refusal", () => {
    expect(
      readRefusalText(
        "API Error: Connection dropped (ECONNRESET)",
        REFUSED,
        "server_error",
      )?.kind,
    ).toBe("provider_down");
    expect(
      readRefusalText(
        "API Error: No response from API",
        REFUSED,
        "server_error",
      )?.kind,
    ).toBe("provider_down");
  });
});

describe("a category never overrides words that were understood", () => {
  test("a status in the sentence keeps its own kind", () => {
    // 429 is a rate limit from the words, whatever the harness also says.
    expect(
      readRefusalText(
        "API Error: Request rejected (429) · This request would exceed the rate limit",
        REFUSED,
        "invalid_request",
      )?.kind,
    ).toBe("rate_limit");
  });

  test("a too-long prompt stays too_long even if the category is vague", () => {
    expect(
      readRefusalText(
        "Prompt is too long · the request is ~210345 tokens (limit 200000)",
        REFUSED,
        "unknown",
      )?.kind,
    ).toBe("too_long");
  });
});

describe("the categories the harness can send", () => {
  const table: Array<[string, string, string]> = [
    ["rate_limit", "You've hit your limit · resets 3pm", "rate_limit"],
    ["billing_error", "Credit balance is too low", "billing"],
    ["server_error", "API Error: No response from API", "provider_down"],
    ["authentication_failed", "The credential was refused", "key"],
    ["unknown", "API Error: Connection error.", "other"],
    // Declining to answer is a refusal the person should read as one; `other` is that sentence.
    ["refusal", "Claude can't help with this.", "other"],
  ];

  for (const [category, text, kind] of table) {
    test(`${category} reads as ${kind}`, () => {
      expect(readRefusalText(text, REFUSED, category)?.kind).toBe(kind);
    });
  }

  test("a category this server does not know changes nothing", () => {
    expect(
      readRefusalText("API Error: Connection error.", REFUSED, "some_new_error")
        ?.kind,
    ).toBe("other");
  });
});
