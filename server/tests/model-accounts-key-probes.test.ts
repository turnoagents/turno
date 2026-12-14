import { describe, expect, test } from "bun:test";
import {
  supportsProbe,
  validateAccountKey,
} from "../src/model-accounts/validation";

/**
 * PROVING A KEY, PROVIDER BY PROVIDER, AGAINST A LOCAL FAKE (#129).
 *
 * NO REAL KEY IS USED AND NO REAL PROVIDER IS CALLED. Each test builds a `fetch` that answers the
 * way that provider's endpoint answers, and asserts what the validator does with it. That is how the
 * CommandCode defect was found without spending anybody's money: its catalogue is PUBLIC — `GET
 * /provider/v1/models` answers `200` with no key at all — so the old probe, which requires a control
 * key to be REFUSED before trusting the endpoint, called every working key "unreachable".
 *
 * The pair of tests below is the whole point: one endpoint that refuses junk (the normal case), and
 * one that accepts it (CommandCode), which must still be able to say a good key is good.
 */

type Answer = { status: number; body?: string };

/** A fake that answers by path and by the key it was given, with no network and no secret. */
function fake(
  handler: (input: { url: string; key: string; method: string }) => Answer,
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const key =
      headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
      headers.get("x-api-key") ??
      "";
    const answer = handler({ url, key, method: init?.method ?? "GET" });
    return new Response(answer.body ?? null, { status: answer.status });
  }) as typeof fetch;
}

const JUNK = "openbot-invalid-control-key";

describe("a private catalogue proves the key, as it always did", () => {
  test("openai: junk is refused, a real key is accepted", async () => {
    const request = fake(({ key }) => ({
      status: key === JUNK ? 401 : 200,
    }));
    expect(await validateAccountKey("openai-api", "sk-real", request)).toBe(
      "ok",
    );
  });

  test("openai: a refused key is invalid, not unreachable", async () => {
    const request = fake(() => ({ status: 401 }));
    expect(await validateAccountKey("openai-api", "sk-wrong", request)).toBe(
      "invalid",
    );
  });

  test("xai answers 400 to junk, which still counts as a refusal", async () => {
    // xAI's own spelling; the validator already allowed for it and must keep doing so.
    const request = fake(({ key }) => ({
      status: key === JUNK ? 400 : 200,
    }));
    expect(await validateAccountKey("xai", "xai-real", request)).toBe("ok");
  });
});

describe("a public catalogue cannot prove anything, so chat does", () => {
  test("commandcode is probed at the endpoint its key actually calls", async () => {
    /*
     * The old behaviour, in one assertion: CommandCode's catalogue answers 200 to junk, so a models
     * probe returns `unreachable` for a PERFECT key. The fix moves the proof to the messages path.
     */
    const request = fake(({ url, key, method }) => {
      if (url.endsWith("/models")) return { status: 200, body: '{"data":[]}' };
      if (method !== "POST") return { status: 404 };
      return { status: key === JUNK ? 401 : 200, body: '{"id":"msg_1"}' };
    });
    expect(await validateAccountKey("commandcode", "cc-real", request)).toBe(
      "ok",
    );
    expect(
      await validateAccountKey("commandcode-anthropic", "cc-real", request),
    ).toBe("ok");
  });

  test("commandcode: a wrong key is invalid, and says so", async () => {
    const request = fake(({ method }) => ({
      status: method === "POST" ? 401 : 200,
    }));
    expect(await validateAccountKey("commandcode", "cc-wrong", request)).toBe(
      "invalid",
    );
  });

  test("commandcode: a 403 naming the plan proves the key authenticated (#255)", async () => {
    const request = fake(({ key }) => ({
      status: key === JUNK ? 401 : 403,
      body:
        key === JUNK
          ? '{"error":{"type":"authentication_error","message":"invalid key"}}'
          : '{"type":"permission_error","message":"MODEL_NOT_IN_PLAN: Claude Sonnet 5 available in Pro and above plans"}',
    }));
    expect(await validateAccountKey("commandcode", "cc-real", request)).toBe(
      "ok",
    );
  });

  test("commandcode: a 403 authentication_error is invalid", async () => {
    const request = fake(({ key }) => ({
      status: key === JUNK ? 401 : 403,
      body:
        key === JUNK
          ? undefined
          : '{"type":"authentication_error","message":"invalid key"}',
    }));
    expect(await validateAccountKey("commandcode", "cc-wrong", request)).toBe(
      "invalid",
    );
  });

  test("commandcode: a 403 with no readable body is invalid", async () => {
    const request = fake(({ key }) => ({
      status: key === JUNK ? 401 : 403,
    }));
    expect(await validateAccountKey("commandcode", "cc-wrong", request)).toBe(
      "invalid",
    );
  });

  test("commandcode: a control that answers 403 is unreachable", async () => {
    const request = fake(({ key }) => ({
      status: key === JUNK ? 403 : 200,
    }));
    expect(await validateAccountKey("commandcode", "cc-real", request)).toBe(
      "unreachable",
    );
  });

  test("the validation log carries the statuses, never the key or the body", async () => {
    const lines: string[] = [];
    const original = console.info;
    console.info = (...values: unknown[]) => {
      lines.push(values.map(String).join(" "));
    };
    try {
      const request = fake(({ key }) => ({
        status: key === JUNK ? 401 : 403,
        body:
          key === JUNK
            ? '{"error":{"type":"authentication_error"}}'
            : '{"type":"permission_error","message":"MODEL_NOT_IN_PLAN: private account detail"}',
      }));
      expect(
        await validateAccountKey("commandcode", "cc-secret-value", request),
      ).toBe("ok");
    } finally {
      console.info = original;
    }
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string)).toEqual({
      type: "model-account-validation",
      provider: "commandcode",
      controlStatus: 401,
      status: 403,
      errorType: "permission_error",
    });
    expect(lines.join(" ")).not.toContain("cc-secret-value");
    expect(lines.join(" ")).not.toContain("private account detail");
  });

  test("commandcode: out of credit is reported as such", async () => {
    const request = fake(({ key }) => ({
      status: key === JUNK ? 401 : 402,
    }));
    expect(await validateAccountKey("commandcode", "cc-broke", request)).toBe(
      "no_balance",
    );
  });

  test("commandcode: a rate limit still proves the key exists", async () => {
    /*
     * A 429 means the key was accepted and the account is throttled. Reporting "unreachable" there
     * would send the person to check a key that is correct.
     */
    const request = fake(({ key }) => ({
      status: key === JUNK ? 401 : 429,
    }));
    expect(await validateAccountKey("commandcode", "cc-busy", request)).toBe(
      "ok",
    );
  });

  test("commandcode: an endpoint that accepts junk proves nothing, so it is unreachable", async () => {
    // The guard that keeps the old mistake from coming back in the other direction.
    const request = fake(() => ({ status: 200 }));
    expect(await validateAccountKey("commandcode", "anything", request)).toBe(
      "unreachable",
    );
  });

  test("commandcode: a network failure is unreachable, never invalid", async () => {
    const request = (async () => {
      throw new Error("socket hang up");
    }) as typeof fetch;
    expect(await validateAccountKey("commandcode", "cc-real", request)).toBe(
      "unreachable",
    );
  });
});

describe("every provider the screen offers a key for has a probe", () => {
  test("the list the picker draws is fully covered", () => {
    /*
     * A provider offered with a key field but no probe would answer "unsupported" and look broken.
     * This is the cheap guard: add a provider to the picker without a probe and it fails here.
     */
    for (const provider of [
      "openai-api",
      "anthropic",
      "minimax",
      "minimax-cn",
      "openrouter",
      "deepseek",
      "xai",
      "gemini",
      "groq",
      "mistral",
      "kimi-coding",
      "kimi-coding-cn",
      "zai",
      "opencode-go",
      "opencode-zen",
      "stepfun",
      "arcee",
      "gmi",
      "actual",
      "alibaba",
      "alibaba-cn",
      "alibaba-coding-plan",
      "alibaba-coding-plan-cn",
      "alibaba-token-plan",
      "alibaba-token-plan-cn",
      "nvidia",
      "ai-gateway",
      "kilocode",
      "huggingface",
      "xiaomi",
      "tencent-tokenhub",
      "ollama-cloud",
      "commandcode",
      "commandcode-anthropic",
      "deepinfra",
      "fireworks",
      "meta-ai",
      "nebius-token-factory",
      "novita",
      "router",
      "upstage",
    ])
      expect({ provider, probed: supportsProbe(provider) }).toEqual({
        provider,
        probed: true,
      });
  });

  test("a provider with no probe answers unsupported, not a guess", async () => {
    expect(
      await validateAccountKey(
        "not-a-provider",
        "x",
        fake(() => ({ status: 200 })),
      ),
    ).toBe("unsupported");
  });
});

describe("each key provider answers the same vocabulary", () => {
  /*
   * The closed set the routes translate: ok, invalid, no_balance, unreachable, unsupported. Every
   * provider must map into it, and a status it does not know must never become "ok".
   */
  const cases: Array<[string, number, string]> = [
    ["openrouter", 200, "ok"],
    ["openrouter", 401, "invalid"],
    ["openrouter", 402, "no_balance"],
    ["deepseek", 500, "unreachable"],
    ["gemini", 200, "ok"],
    ["mistral", 403, "invalid"],
    ["groq", 429, "unreachable"],
  ];
  for (const [provider, status, expected] of cases)
    test(`${provider} with ${status} is ${expected}`, async () => {
      let calls = 0;
      const request = (async () =>
        new Response(null, {
          status: ++calls === 1 ? 401 : status,
        })) as typeof fetch;
      expect(await validateAccountKey(provider, "test-secret", request)).toBe(
        expected as never,
      );
    });
});
