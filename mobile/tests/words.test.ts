import { describe, expect, test } from "bun:test";
import { say } from "../src/words";

/*
 * THE WORDS ON THE PHONE (`MOBILE-APP` #122). The screens were written in English and the product
 * speaks pt-BR; every sentence a person reads now goes through `say()`, and a sentence with no entry
 * shows in English — which this catches, because the fallback is the English key itself.
 *
 * These are the sentences the issue's acceptance touches: signing in, the lists, approving, and the
 * address screen. A new screen with a missing entry fails here only if it is listed; the point is to
 * keep the ones a person cannot get past translated.
 */
describe("the phone's sentences", () => {
  test("the screens a person must pass through are in Portuguese", () => {
    for (const key of [
      "Sign in to Turno",
      "Sign in with {{provider}}",
      "Continue with your organization account.",
      "Needs you",
      "Questions and approvals",
      "Conversations",
      "Approve",
      "Deny",
      "Allow once",
      "Connect to your Turno",
      "Server address",
      "Scan QR code",
    ]) {
      const text = say(key);
      // The fallback is the English key itself, so a translated sentence must differ from it.
      expect({ key, translated: text !== key }).toEqual({
        key,
        translated: true,
      });
    }
  });

  test("a sentence with a name fills it in", () => {
    expect(say("Welcome, {{name}}", { name: "Maya" })).toBe("Olá, Maya");
  });

  test("a missing entry falls back to the key, never to an empty control", () => {
    expect(say("A sentence nobody wrote yet")).toBe(
      "A sentence nobody wrote yet",
    );
  });

  test("a placeholder with no value is left alone, not replaced with undefined", () => {
    expect(say("Sign in with {{provider}}")).toBe("Entrar com {{provider}}");
    expect(say("Sign in with {{provider}}", { provider: "google" })).toBe(
      "Entrar com google",
    );
  });
});
