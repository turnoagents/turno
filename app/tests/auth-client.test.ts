import { describe, expect, test } from "bun:test";
import {
  EMAIL_ALREADY_HAS_ACCOUNT,
  providerName,
  signInWith,
  signInWithEmailDomain,
  SIGN_UP_CLOSED,
  signInWithPassword,
  signUpWithEmail,
  WRONG_CREDENTIALS,
} from "@/lib/auth/client";

/*
 * A browser origin, which the sign-in call needs for its callback URL and this environment has no
 * window to supply. Stubbed rather than designed around: where the browser sends somebody back to
 * is the browser's own business, and threading it through as an argument would only move the same
 * value to the caller.
 */
(globalThis as { window?: unknown }).window = {
  location: { origin: "http://localhost:3010" },
};

/**
 * Starting sign-in, for each provider a deployment can configure.
 *
 * The point of these is that all three go the same way. Okta is served by the generic OAuth plugin
 * rather than as a named provider, and it would have been easy to give it its own call; it does not
 * have one because the browser should not know which kind of provider it is asking for, so that a
 * deployment can gain one without the app being rebuilt.
 */
describe("signInWith", () => {
  test.each(["google", "microsoft", "okta"] as const)(
    "starts %s through the same call",
    async (provider) => {
      const asked: string[] = [];

      await signInWith(provider, async (input) => {
        asked.push(input.provider);
        return {};
      });

      expect(asked).toEqual([provider]);
    },
  );

  test("sends the browser back where it started", async () => {
    let callbackURL = "";

    await signInWith("google", async (input) => {
      callbackURL = input.callbackURL;
      return {};
    });

    expect(callbackURL).toBe("http://localhost:3010");
  });

  /**
   * A callbackURL that was asked for is the one that gets used.
   *
   * THE DEFAULT ABOVE IS NOT THE PROPERTY. Pinning only the no-argument case leaves the whole
   * resume mechanism untested: a body that builds `window.location.origin` for itself and never
   * reads its third parameter passes "sends the browser back where it started" exactly as this
   * one does, and the brokered flow somebody was signing back in to resume ends at the home
   * screen with the verifier never asked for. The URL asserted here is the shape
   * `resumeUrlFor` produces, since that is the only caller that passes one.
   */
  test("carries the callbackURL it was given, not the origin", async () => {
    const resume = "http://localhost:3010/api/plugins/arcade/verify?flow_id=h1";
    let asked = "";

    await signInWith(
      "google",
      async (input) => {
        asked = input.callbackURL;
        return {};
      },
      resume,
    );

    expect(asked).toBe(resume);
  });

  test("throws what the client said when it refuses", async () => {
    const refuse = async () => ({
      error: { message: "That provider is not configured." },
    });

    expect(signInWith("okta", refuse)).rejects.toThrow(
      "That provider is not configured.",
    );
  });

  /**
   * A refusal with nothing to say still has to name the provider.
   *
   * With one button this did not matter. With three, "Could not start sign-in" leaves somebody
   * looking at three buttons with no idea which one failed.
   */
  test("names the provider when the client says nothing", async () => {
    const refuse = async () => ({ error: {} });

    expect(signInWith("microsoft", refuse)).rejects.toThrow("Microsoft");
  });

  test("resolves quietly when the redirect is under way", async () => {
    expect(
      signInWith("google", async () => ({ error: null })),
    ).resolves.toBeUndefined();
  });
});

/**
 * Starting sign-in through whichever identity provider covers an address.
 *
 * The SSO leg had no test of its own, and the screen test that drives it replaces this module, so
 * everything below was unpinned: the address could have been dropped, the callbackURL discarded,
 * the refusal swallowed. It is the same call as `signInWith` with a different first argument, and
 * it carries the resume URL for the same reason — somebody whose session lapsed mid-authorization
 * signs back in through their company's IdP and has to land on the verifier, not on the home
 * screen.
 */
describe("signInWithEmailDomain", () => {
  test("hands the address to the starter", async () => {
    let asked = "";

    await signInWithEmailDomain("someone@company.com", async (input) => {
      asked = input.email;
      return {};
    });

    expect(asked).toBe("someone@company.com");
  });

  test("sends the browser back where it started", async () => {
    let callbackURL = "";

    await signInWithEmailDomain("someone@company.com", async (input) => {
      callbackURL = input.callbackURL;
      return {};
    });

    expect(callbackURL).toBe("http://localhost:3010");
  });

  /** The resume half, for the reason given over the same test for `signInWith`. */
  test("carries the callbackURL it was given, not the origin", async () => {
    const resume = "http://localhost:3010/api/plugins/arcade/verify?flow_id=h1";
    let asked = "";

    await signInWithEmailDomain(
      "someone@company.com",
      async (input) => {
        asked = input.callbackURL;
        return {};
      },
      resume,
    );

    expect(asked).toBe(resume);
  });

  test("throws what the client said when it refuses", async () => {
    const refuse = async () => ({
      error: { message: "That domain is registered to another tenant." },
    });

    expect(
      signInWithEmailDomain("someone@company.com", refuse),
    ).rejects.toThrow("That domain is registered to another tenant.");
  });

  test("says no provider is registered when the client says nothing", async () => {
    const refuse = async () => ({ error: {} });

    expect(
      signInWithEmailDomain("someone@company.com", refuse),
    ).rejects.toThrow("No identity provider is registered for that address.");
  });

  test("resolves quietly when the redirect is under way", async () => {
    expect(
      signInWithEmailDomain("someone@company.com", async () => ({
        error: null,
      })),
    ).resolves.toBeUndefined();
  });
});

describe("providerName", () => {
  test("gives each provider the name people call it", () => {
    expect(providerName("google")).toBe("Google");
    expect(providerName("microsoft")).toBe("Microsoft");
    expect(providerName("okta")).toBe("Okta");
  });
});

/**
 * The email-and-password leg. A deployment with no identity provider signs people in here, so the
 * three things it must never do are: keep a password after the attempt, say whether an address has
 * an account, or call a server it could not reach a wrong password.
 */
describe("signInWithPassword", () => {
  test("hands the address, the password and the return URL to the starter", async () => {
    const asked: { email: string; password: string; callbackURL: string }[] =
      [];

    await signInWithPassword(
      "demo@revenda.local",
      "correct-horse-battery-staple",
      "http://localhost:3010/after",
      async (input) => {
        asked.push(input);
        return {};
      },
    );

    expect(asked).toEqual([
      {
        email: "demo@revenda.local",
        password: "correct-horse-battery-staple",
        callbackURL: "http://localhost:3010/after",
      },
    ]);
  });

  test("returns quietly when the session was made", async () => {
    await expect(
      signInWithPassword("a@b.test", "password", undefined, async () => ({
        error: null,
      })),
    ).resolves.toBeUndefined();
  });

  test.each([400, 401, 403])(
    "a %i refusal is the one sentence that cannot reveal an account",
    async (status) => {
      await expect(
        signInWithPassword("a@b.test", "password", undefined, async () => ({
          error: { status },
        })),
      ).rejects.toThrow(WRONG_CREDENTIALS);
    },
  );

  test("Better Auth's own invalid-credentials code is the same sentence", async () => {
    await expect(
      signInWithPassword("a@b.test", "password", undefined, async () => ({
        error: { status: 200, code: "INVALID_EMAIL_OR_PASSWORD" },
      })),
    ).rejects.toThrow(WRONG_CREDENTIALS);
  });

  test("too many attempts is said as itself", async () => {
    await expect(
      signInWithPassword("a@b.test", "password", undefined, async () => ({
        error: { status: 429 },
      })),
    ).rejects.toThrow("Too many attempts");
  });

  test("a server failure is not blamed on the password", async () => {
    await expect(
      signInWithPassword("a@b.test", "password", undefined, async () => ({
        error: { status: 503 },
      })),
    ).rejects.toThrow("Couldn't sign in. Try again.");
  });

  test("a request that never arrived says so, and keeps the password out of it", async () => {
    try {
      await signInWithPassword("a@b.test", "secret", undefined, async () => {
        throw new TypeError("Failed to fetch");
      });
      throw new Error("expected a refusal");
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error);
      // Fixed text, so the screen can translate it; t() puts the product's name in.
      expect(said).toBe(
        "Couldn't reach OpenBot. Check your connection and try again.",
      );
      expect(said).not.toContain("secret");
    }
  });
});

/** Creating an account with an email address (#309): what it sends, and each refusal said as itself. */
describe("signUpWithEmail", () => {
  test("hands the starter the name, the address, the password and the way back", async () => {
    let asked: unknown;
    await signUpWithEmail(
      "Maya Lin",
      "maya@vinhoria.com.br",
      "senha-forte-1",
      "http://localhost:3010/back",
      async (input) => {
        asked = input;
        return {};
      },
    );
    expect(asked).toEqual({
      name: "Maya Lin",
      email: "maya@vinhoria.com.br",
      password: "senha-forte-1",
      callbackURL: "http://localhost:3010/back",
    });
  });

  test("an address that already has an account says so, not 'wrong password'", async () => {
    expect(
      signUpWithEmail("A", "a@b.co", "12345678", undefined, async () => ({
        error: { status: 422, code: "USER_ALREADY_EXISTS" },
      })),
    ).rejects.toThrow(EMAIL_ALREADY_HAS_ACCOUNT);
  });

  test("a server that keeps sign-up closed says it is not open", async () => {
    expect(
      signUpWithEmail("A", "a@b.co", "12345678", undefined, async () => ({
        error: { status: 403, code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" },
      })),
    ).rejects.toThrow(SIGN_UP_CLOSED);
  });

  test("a request that never arrived is said as a connection problem", async () => {
    expect(
      signUpWithEmail("A", "a@b.co", "12345678", undefined, async () => {
        throw new Error("network");
      }),
    ).rejects.toThrow("Couldn't reach OpenBot");
  });
});
