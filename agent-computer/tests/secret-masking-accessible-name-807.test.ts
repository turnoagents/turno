import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { parseAriaSnapshot } from "../src/aria-snapshot";
import {
  hiddenValues,
  MASKED_VALUE,
  maskSensitiveValues,
  mayHoldTypedValue,
  PERSON_FILLED_VALUE,
} from "../src/secret-masking";

describe("secret masking of accessible names (#807 / Hermes #167502)", () => {
  test("masks both value and accessible name on a password/token field whose aria-label mirrors the secret", () => {
    const secret = "tok_live_super_secret_807";
    const snapshot = parseAriaSnapshot(
      [
        `- textbox "Account email" [ref=e1]: alice@example.com`,
        `- textbox "API token (${secret})" [ref=e2]: ${secret}`,
        `- 'textbox "Password: ${secret}" [ref=e3]'`,
      ].join("\n"),
    );

    // Both filled and value-less sensitive controls with an accessible name must be checked.
    expect(mayHoldTypedValue(snapshot.elements[1]!)).toBe(true);
    expect(mayHoldTypedValue(snapshot.elements[2]!)).toBe(true);

    const masked = maskSensitiveValues(
      snapshot.elements,
      new Set(["e2", "e3"]),
    );

    expect(masked[0]).toMatchObject({
      ref: "e1",
      name: "Account email",
      value: "alice@example.com",
    });
    expect(masked[1]).toMatchObject({
      ref: "e2",
      name: MASKED_VALUE,
      value: MASKED_VALUE,
    });
    expect(masked[2]).toMatchObject({
      ref: "e3",
      name: MASKED_VALUE,
    });
    expect(masked[2]?.value).toBeUndefined();
    expect(JSON.stringify(masked)).not.toContain(secret);
  });

  test("hiddenValues queries value-less password/token fields that carry an accessible name", async () => {
    const secret = "hunter2_from_aria_label";
    const snapshot = parseAriaSnapshot(
      [
        `- textbox "Username" [ref=e1]: alice`,
        `- textbox "Password (${secret})" [ref=e2]`,
        `- textbox "Telephone" [ref=e3]: 555-0100`,
      ].join("\n"),
    );

    const queriedRefs: string[] = [];
    const fakePage = {
      locator(selector: string) {
        const ref = selector.replace("aria-ref=", "");
        queriedRefs.push(ref);
        return {
          async evaluate() {
            if (ref === "e2") return "sensitive" as const;
            if (ref === "e3") return "filled" as const;
            return null;
          },
        };
      },
    } as unknown as Page;

    const hidden = await hiddenValues(fakePage, snapshot.elements);
    expect(queriedRefs).toContain("e2");
    expect(hidden.get("e2")).toBe(MASKED_VALUE);
    expect(hidden.get("e3")).toBe(PERSON_FILLED_VALUE);

    const masked = maskSensitiveValues(snapshot.elements, hidden);
    expect(masked.find((el) => el.ref === "e2")?.name).toBe(MASKED_VALUE);
    expect(masked.find((el) => el.ref === "e3")).toMatchObject({
      name: "Telephone",
      value: PERSON_FILLED_VALUE,
    });
    expect(JSON.stringify(masked)).not.toContain(secret);
  });
});
