import { describe, expect, test } from "bun:test";
import {
  readRefusal,
  refusalSentence,
  resetInstantFrom,
} from "../src/agents/provider-refusal";

/**
 * A SPENT LIMIT SAYS WHEN IT COMES BACK (#129, CEO 15/11).
 *
 * THE COMPLAINT. The generic sentence was "The provider refused the request", and the rate-limit one
 * was "wait a minute" — the same wording whether the window was two seconds or the rest of the day.
 * The CEO asked for a sentence that says the limit ran out AND when it returns.
 *
 * The instant comes from the provider, in one of several spellings, so the reading is tested on its
 * own before the sentence that uses it. Nothing here calls a provider: the headers are literals.
 */

const header = (values: Record<string, string>) => ({
  get: (name: string) => values[name.toLowerCase()] ?? null,
});

const NOW = 1_800_000_000_000; // a fixed clock, so the expectations are exact

describe("the instant a limit lifts, from the provider's own headers", () => {
  test("Retry-After in seconds is added to now", () => {
    expect(resetInstantFrom(header({ "retry-after": "90" }), NOW)).toBe(
      NOW + 90_000,
    );
  });

  test("Retry-After as an HTTP date is taken as it is", () => {
    const at = "Sun, 15 Nov 2026 18:30:00 GMT";
    expect(resetInstantFrom(header({ "retry-after": at }), NOW)).toBe(
      Date.parse(at),
    );
  });

  test("the duration spelling OpenAI and Anthropic use is understood", () => {
    // "6m0s" is what OpenAI's x-ratelimit-reset-requests looks like.
    expect(
      resetInstantFrom(header({ "x-ratelimit-reset-requests": "6m0s" }), NOW),
    ).toBe(NOW + 360_000);
    expect(
      resetInstantFrom(header({ "x-ratelimit-reset-tokens": "1.5s" }), NOW),
    ).toBe(NOW + 1_500);
    expect(
      resetInstantFrom(
        header({ "anthropic-ratelimit-tokens-reset": "2h" }),
        NOW,
      ),
    ).toBe(NOW + 7_200_000);
  });

  test("a plain number is a duration when small and an instant when large", () => {
    expect(resetInstantFrom(header({ "x-ratelimit-reset": "30" }), NOW)).toBe(
      NOW + 30_000,
    );
    // Epoch seconds, the other shape the same header takes.
    expect(
      resetInstantFrom(header({ "x-ratelimit-reset": "1800000060" }), NOW),
    ).toBe(1_800_000_060_000);
  });

  test("nothing usable is undefined, never a guess", () => {
    // A wrong time is worse than no time: the person would come back to a limit still closed.
    expect(resetInstantFrom(undefined, NOW)).toBeUndefined();
    expect(resetInstantFrom(header({}), NOW)).toBeUndefined();
    expect(
      resetInstantFrom(header({ "retry-after": "soon" }), NOW),
    ).toBeUndefined();
    expect(
      resetInstantFrom(header({ "x-ratelimit-reset": "later" }), NOW),
    ).toBeUndefined();
  });
});

describe("the sentence names the limit and its time", () => {
  const provider = { provider: "Anthropic", signIn: false };

  test("with a time, the sentence says when it comes back", () => {
    const sentence = refusalSentence(
      {
        kind: "rate_limit",
        status: 429,
        said: "rate limit exceeded",
        resetsAtMs: NOW,
      },
      provider,
    );
    // The instant is written, not the words "soon" or "a minute".
    expect(sentence).toContain(new Date(NOW).toISOString());
    expect(sentence).toContain("used up");
    expect(sentence).not.toContain("Wait a minute");
  });

  test("without a time, the sentence admits it instead of inventing one", () => {
    const sentence = refusalSentence(
      { kind: "rate_limit", status: 429, said: "rate limit exceeded" },
      provider,
    );
    expect(sentence).toContain("used up");
    expect(sentence).toContain("did not say");
    // The old wording promised a minute it could not know.
    expect(sentence).not.toContain("Wait a minute");
  });

  test("the provider's name is in it, so a person with two plans knows which", () => {
    expect(
      refusalSentence(
        { kind: "rate_limit", status: 429, said: "x", resetsAtMs: NOW },
        { provider: "OpenAI", signIn: false },
      ),
    ).toContain("OpenAI");
  });

  test("an out-of-credit refusal is not turned into a rate limit", () => {
    /*
     * The two are different facts and the fix must not merge them: credit does not come back with
     * time, and telling somebody to wait would be advice that never works.
     */
    const sentence = refusalSentence(
      { kind: "billing", status: 402, said: "Your credit balance is too low" },
      provider,
    );
    expect(sentence).not.toContain("comes back at");
  });
});

describe("the reset instant travels on the error a run throws", () => {
  test("readRefusal keeps the time from the response headers", () => {
    /*
     * The AI SDK's `APICallError` puts the headers on the error. This proves the instant is read
     * there and kept on the `Refusal`, which is what the sentence and the app both read.
     */
    const error = Object.assign(new Error("429 rate limit"), {
      statusCode: 429,
      responseBody: '{"error":{"message":"rate limit reached"}}',
      responseHeaders: { "retry-after": "120" },
    });
    const refusal = readRefusal(error);
    expect(refusal?.kind).toBe("rate_limit");
    expect(refusal?.resetsAtMs).toBeGreaterThan(Date.now() + 100_000);
  });

  test("a rate limit whose time is only in the provider's words is read too", () => {
    /*
     * FOUND IN A REAL LOG, not invented: OpenAI answers "Rate limit reached for gpt-… on tokens per
     * min (TPM): Limit 30000, Used 30000, Requested 900. Please try again in 1.8s." — the instant is
     * in the MESSAGE, and the response carries no usable header. A fix that only read headers would
     * still say "the provider did not say" about a provider that plainly did.
     */
    const error = Object.assign(
      new Error(
        "Failed after 3 attempts. Last error: Rate limit reached for gpt-6.1-terra on tokens per min (TPM): Limit 30000, Used 30000, Requested 900. Please try again in 1.8s.",
      ),
      {
        statusCode: 429,
        responseBody:
          "Rate limit reached for gpt-6.1-terra on tokens per min (TPM): Limit 30000, Used 30000, Requested 900. Please try again in 1.8s.",
      },
    );
    const refusal = readRefusal(error);
    expect(refusal?.kind).toBe("rate_limit");
    expect(refusal?.resetsAtMs).toBeGreaterThan(Date.now() + 500);
    expect(refusal?.resetsAtMs).toBeLessThan(Date.now() + 5_000);
  });

  test("a refusal with no header carries no instant", () => {
    const error = Object.assign(new Error("429 rate limit"), {
      statusCode: 429,
      responseBody: '{"error":{"message":"rate limit reached"}}',
    });
    const refusal = readRefusal(error);
    expect(refusal?.kind).toBe("rate_limit");
    expect(refusal?.resetsAtMs).toBeUndefined();
  });
});
