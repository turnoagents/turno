import { describe, expect, test } from "bun:test";
import { failureText, say } from "../src/words";

/*
 * WHAT A FAILED CALL SAYS ON THE PHONE (`MOBILE-APP` #122). A browser's own network error is English
 * and unactionable ("Failed to fetch"), and the app is pt-BR: the person read a sentence that told
 * them nothing in a language the rest of the product does not use.
 */
describe("a failed call, in words a person can act on", () => {
  test("a browser's network error says what to check", () => {
    expect(failureText(new TypeError("Failed to fetch"))).toBe(
      say(
        "No connection to Turno. Check that your computer is on, awake and on the same Tailscale network.",
      ),
    );
    expect(failureText(new Error("Network request failed"))).toContain(
      "Tailscale",
    );
    expect(failureText(new Error("Load failed"))).toContain("Tailscale");
  });

  test("the server's own sentence is passed through: it is already pt-BR and specific", () => {
    expect(failureText(new Error("Essa conta não serve este modelo."))).toBe(
      "Essa conta não serve este modelo.",
    );
  });

  test("something that is not an error still says something", () => {
    expect(failureText(undefined)).toBe(say("Could not complete this action."));
    expect(failureText("texto solto")).toBe("texto solto");
  });
});
