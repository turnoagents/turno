import { describe, expect, test } from "bun:test";
import { parseAriaSnapshot } from "../src/aria-snapshot";
import {
  HIDDEN_FIELD_SELECTOR,
  hiddenAs,
  hiddenValues,
  inputFills,
  keyFills,
  MASKED_VALUE,
  markElementSecret,
  maskSensitiveValues,
  mayHoldTypedValue,
  PERSON_FILLED_ATTRIBUTE,
  PERSON_FILLED_VALUE,
  SECRET_ATTRIBUTE,
  SENSITIVE_FIELD_SELECTOR,
} from "../src/secret-masking";

/**
 * Sentinel 95, item 6 (#807): um token digitado num campo comum, ou um valor colado durante o
 * takeover, não pode voltar pelo snapshot nem pela captura. Campos `type=password` já são cobertos
 * pelo teste da entrega; aqui o ataque é o campo comum e o valor colado.
 *
 * Sem DOM: as decisões puras (marcação, seleção e máscara) são exercitadas com um elemento falso; a
 * consulta ao vivo é coberta pelo teste da entrega com um `Page` falso.
 */

type FakeElement = {
  attributes: Map<string, string>;
  styleValues: Map<string, string>;
  style: { setProperty: (name: string, value: string) => void };
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  matches: (selector: string) => boolean;
};

function fakeElement(matches: string[] = []): FakeElement {
  const attributes = new Map<string, string>();
  const styleValues = new Map<string, string>();
  return {
    attributes,
    styleValues,
    style: {
      setProperty(name, value) {
        styleValues.set(name, value);
      },
    },
    setAttribute(name, value) {
      attributes.set(name, value);
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    matches: (selector) => matches.includes(selector),
  };
}

describe("Sentinel 95: segredo em campo comum e valor colado (#807)", () => {
  test("a senha é mascarada pela seleção que o snapshot e a captura usam", () => {
    const element = fakeElement([SENSITIVE_FIELD_SELECTOR]);
    expect(
      hiddenAs(element as never, {
        sensitive: SENSITIVE_FIELD_SELECTOR,
        filled: `[${PERSON_FILLED_ATTRIBUTE}]`,
      }),
    ).toBe("sensitive");
    expect(SENSITIVE_FIELD_SELECTOR).toContain("input[type=password]");
    expect(HIDDEN_FIELD_SELECTOR).toContain("input[type=password]");
  });

  test("token sem type=password fica sensível depois de marcar e não volta no snapshot", () => {
    const secret = "tok_live_sentinel_95_token_field";
    const element = fakeElement([SENSITIVE_FIELD_SELECTOR]);
    // É o que o pedido de segredo faz depois de preencher o campo (index.ts, sign-in.ts).
    markElementSecret(element as never, SECRET_ATTRIBUTE);

    expect(element.attributes.get(SECRET_ATTRIBUTE)).toBe("true");
    expect(element.styleValues.get("-webkit-text-security")).toBe("disc");
    expect(SENSITIVE_FIELD_SELECTOR).toContain(`[${SECRET_ATTRIBUTE}]`);
    expect(HIDDEN_FIELD_SELECTOR).toContain(`[${SECRET_ATTRIBUTE}]`);

    const snapshot = parseAriaSnapshot(
      `- textbox "API token (${secret})" [ref=e1]: ${secret}`,
    );
    expect(mayHoldTypedValue(snapshot.elements[0]!)).toBe(true);
    const masked = maskSensitiveValues(
      snapshot.elements,
      new Map([["e1", MASKED_VALUE]]),
    );
    expect(masked[0]).toMatchObject({
      name: MASKED_VALUE,
      value: MASKED_VALUE,
    });
    expect(JSON.stringify(masked)).not.toContain(secret);
  });

  test("colar conta como digitar e o valor colado não volta no snapshot", () => {
    const pasted = "sentinel-95-pasted-value";
    expect(keyFills("Control+V")).toBe("typed");
    expect(inputFills({ type: "text" } as never)).toBe("typed");
    expect(
      inputFills({ type: "key", event: "down", key: "Control+V" } as never),
    ).toBe("typed");
    expect(HIDDEN_FIELD_SELECTOR).toContain(`[${PERSON_FILLED_ATTRIBUTE}]`);

    const snapshot = parseAriaSnapshot(
      `- textbox "Telephone" [ref=e1]: ${pasted}`,
    );
    const masked = maskSensitiveValues(
      snapshot.elements,
      new Map([["e1", PERSON_FILLED_VALUE]]),
    );
    expect(masked[0]).toMatchObject({
      name: "Telephone",
      value: PERSON_FILLED_VALUE,
    });
    expect(JSON.stringify(masked)).not.toContain(pasted);
  });

  test("campo com as duas marcas conta como sensível (a mais forte)", () => {
    const element = fakeElement([
      SENSITIVE_FIELD_SELECTOR,
      `[${PERSON_FILLED_ATTRIBUTE}]`,
    ]);
    expect(
      hiddenAs(element as never, {
        sensitive: SENSITIVE_FIELD_SELECTOR,
        filled: `[${PERSON_FILLED_ATTRIBUTE}]`,
      }),
    ).toBe("sensitive");
  });

  test("um campo que não pode ser lido na hora é tratado como sensível", async () => {
    const snapshot = parseAriaSnapshot(`- textbox "Token" [ref=e1]: abc`);
    const fakePage = {
      locator() {
        return {
          async evaluate() {
            throw new Error("frame detached");
          },
        };
      },
    } as never;

    const hidden = await hiddenValues(fakePage, snapshot.elements);
    expect(hidden.get("e1")).toBe(MASKED_VALUE);
  });
});
