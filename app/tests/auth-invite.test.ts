import { describe, expect, test } from "bun:test";
import { readSignupInvite, signUpWithInvite } from "@/lib/auth/invite";

function fetchAnswer(
  body: unknown,
  status = 200,
): { fetch: typeof fetch; calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = [];
  return {
    calls,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), ...(init ? { init } : {}) });
      return Response.json(body, { status });
    }) as typeof fetch,
  };
}

describe("reading an invitation", () => {
  test("keeps the token a value and asks in the screen's language", async () => {
    const answer = fetchAnswer({
      valid: true,
      email: "pessoa@empresa.test",
      expiresAt: "2026-11-25T12:00:00.000Z",
      requestUrl: "https://turno.test/acesso",
    });
    const read = await readSignupInvite("a b+c", answer.fetch);
    expect(answer.calls[0]?.url).toBe("/api/auth/invite?token=a%20b%2Bc");
    expect(
      new Headers(answer.calls[0]?.init?.headers).get("accept-language"),
    ).toBe("en");
    expect(read).toEqual({
      valid: true,
      email: "pessoa@empresa.test",
      expiresAt: "2026-11-25T12:00:00.000Z",
      requestUrl: "https://turno.test/acesso",
    });
  });

  test("a spent link keeps the server's sentence and the request link", async () => {
    const answer = fetchAnswer(
      {
        valid: false,
        error: "invite_invalid",
        message: "Este convite venceu ou já foi usado. Peça um novo convite.",
        requestUrl: "https://turno.test/acesso",
      },
      410,
    );
    expect(await readSignupInvite("spent", answer.fetch)).toEqual({
      valid: false,
      message: "Este convite venceu ou já foi usado. Peça um novo convite.",
      requestUrl: "https://turno.test/acesso",
    });
  });
});

describe("signing up through an invitation", () => {
  test("posts the token, the fixed address and the password with the session cookie", async () => {
    const answer = fetchAnswer({ user: { email: "pessoa@empresa.test" } });
    await signUpWithInvite(
      {
        token: "tok",
        email: "pessoa@empresa.test",
        password: "long-password-310",
      },
      answer.fetch,
    );
    expect(answer.calls[0]?.url).toBe("/api/auth/invite/sign-up");
    expect(answer.calls[0]?.init?.method).toBe("POST");
    expect(answer.calls[0]?.init?.credentials).toBe("include");
    expect(JSON.parse(String(answer.calls[0]?.init?.body))).toEqual({
      token: "tok",
      email: "pessoa@empresa.test",
      password: "long-password-310",
    });
  });

  test("a refusal is the server's sentence, not a generic one", async () => {
    const answer = fetchAnswer(
      {
        error: "invite_invalid",
        message: "Este convite venceu ou já foi usado. Peça um novo convite.",
      },
      410,
    );
    expect(
      signUpWithInvite(
        {
          token: "spent",
          email: "pessoa@empresa.test",
          password: "long-enough",
        },
        answer.fetch,
      ),
    ).rejects.toThrow("Este convite venceu ou já foi usado.");
  });

  test("a server that never answered is said in retryable terms", async () => {
    const offline = (async () => {
      throw new TypeError("network down");
    }) as unknown as typeof fetch;
    expect(
      signUpWithInvite(
        { token: "tok", email: "pessoa@empresa.test", password: "long-enough" },
        offline,
      ),
    ).rejects.toThrow("Couldn't reach OpenBot. Check your connection");
  });
});
