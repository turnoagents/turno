/**
 * #456 (acréscimo): connecting an account refreshes the model catalogue on screen.
 *
 * THE BUG WAS A MISSING INVALIDATION, NOT A MISSING REQUEST. `/api/models` answers from a catalogue
 * the server builds from the person's accounts, and the screen keeps that answer for five minutes.
 * The panels that connect an account invalidated `accountKeys` only, so a person who had just signed
 * a plan in stayed on the old answer — "Nenhum modelo pode rodar ainda" — until the hold expired.
 *
 * These read the source rather than drive a browser: the behaviour is one call next to another, and
 * a test that renders the whole panel would fail for reasons that are not this one. The rule being
 * held is exact — the catalogue's own key is invalidated wherever an account is added or a session
 * starts or ends.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const app = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(app, path), "utf8");

describe("the model catalogue follows an account change (#456)", () => {
  test("connecting a provider in the accounts panel rereads the catalogue", () => {
    const panel = read("src/components/accounts/accounts-panel.tsx");
    expect(panel).toContain('from "@/lib/models/queries"');
    expect(panel).toMatch(
      /onAdded=\{\(\) => \{[\s\S]*?invalidateQueries\(\{ queryKey: modelKeys\.all \}\)/,
    );
  });

  test("starting or ending the Turno account rereads the catalogue too", () => {
    const action = read("src/lib/auth/account-action.ts");
    expect(action).toContain('from "@/lib/models/queries"');
    expect(action).toMatch(
      /invalidateQueries\(\{ queryKey: modelKeys\.all \}\)/,
    );
  });

  test("the assistant step already did it, and still does", () => {
    // The first-run screen is the one that got this right; it stays the reference for the others.
    const step = read("src/components/first-run/ai-step.tsx");
    expect(step).toMatch(/invalidateQueries\(\{ queryKey: modelKeys\.all \}\)/);
  });
});
