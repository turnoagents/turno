import { describe, expect, test } from "bun:test";
import {
  addressFromLink,
  connectEnabled,
  pairingFromLink,
  parseServerAddress,
} from "../src/address";

/*
 * THE ADDRESS A PERSON GIVES THE APP (`MOBILE-APP` #122). It is typed, or read from the desktop's QR,
 * and it decides where every request goes — so what it accepts, what it refuses and what it keeps
 * matter more here than in most fields.
 */

describe("an address someone types", () => {
  test("a bare host becomes HTTPS, because nobody types a scheme", () => {
    expect(parseServerAddress("turno.minha-rede.ts.net")).toEqual({
      ok: true,
      url: "https://turno.minha-rede.ts.net",
    });
  });

  test("the origin is kept and nothing after it", () => {
    expect(parseServerAddress("https://turno.example.com/")).toEqual({
      ok: true,
      url: "https://turno.example.com",
    });
    // A path is not part of the address: the app appends its own API paths.
    expect(
      parseServerAddress("https://turno.example.com/qualquer/coisa"),
    ).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  test("http is refused on a public host, which would be the address in the clear", () => {
    expect(parseServerAddress("http://turno.example.com")).toEqual({
      ok: false,
      reason: "insecure",
    });
  });

  test("whitespace around it is not part of the address", () => {
    expect(parseServerAddress("  https://turno.example.com  ")).toEqual({
      ok: true,
      url: "https://turno.example.com",
    });
  });

  test("an empty field says what to do, not that it is invalid", () => {
    expect(parseServerAddress("   ")).toEqual({ ok: false, reason: "empty" });
  });

  test("credentials, a query or a fragment are refused", () => {
    for (const given of [
      "https://user:secret@turno.example.com",
      "https://turno.example.com/?token=abc",
      "https://turno.example.com/#x",
    ])
      expect(parseServerAddress(given)).toEqual({
        ok: false,
        reason: "invalid",
      });
  });

  test("another scheme is not an address", () => {
    expect(parseServerAddress("ftp://turno.example.com")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  test("nonsense is invalid rather than a false success", () => {
    expect(parseServerAddress("não é um endereço")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });
});

describe("the QR code the desktop shows", () => {
  const code = (url: string) =>
    `turno://connect?url=${encodeURIComponent(url)}`;

  test("carries the address and nothing else", () => {
    expect(addressFromLink(code("https://turno.minha-rede.ts.net"))).toBe(
      "https://turno.minha-rede.ts.net",
    );
  });

  test("a code with no address connects to nothing", () => {
    expect(addressFromLink("turno://connect")).toBeNull();
  });

  test("another app's code is not read as ours", () => {
    expect(
      addressFromLink(`openbotmobile://connect?url=https%3A%2F%2Fx.com`),
    ).toBeNull();
    expect(addressFromLink("https://turno.example.com")).toBeNull();
  });

  test("an address the app would refuse is not smuggled in through a code", () => {
    expect(addressFromLink(code("http://turno.example.com"))).toBeNull();
    expect(
      addressFromLink(code("https://user:secret@turno.example.com")),
    ).toBeNull();
  });

  test("extra material in the link is refused, not ignored", () => {
    expect(addressFromLink(`${code("https://turno.example.com")}&x=1`)).toBe(
      "https://turno.example.com",
    );
    expect(
      addressFromLink(
        "turno://connect/extra?url=https%3A%2F%2Fturno.example.com",
      ),
    ).toBeNull();
    expect(
      addressFromLink(`${code("https://turno.example.com")}#frag`),
    ).toBeNull();
  });
});

/*
 * THE PAIRING CODE (`MOBILE-APP` #122). The QR carries an address and sometimes a one-time code, in
 * the fragment so no server sees it. Reading is all this does: the screen shows the address and asks
 * before the app switches, because a QR must never move the app somewhere on its own.
 */
describe("the code a QR carries", () => {
  const link = (address: string, code?: string) =>
    `turno://connect?url=${encodeURIComponent(address)}${
      code ? `#code=${code}` : ""
    }`;

  test("an address and a code are both read", () => {
    expect(
      pairingFromLink(link("https://turno.example.com", "abc12345")),
    ).toEqual({
      address: "https://turno.example.com",
      code: "abc12345",
    });
  });

  test("an address alone still pairs, signing in on the phone", () => {
    expect(pairingFromLink(link("https://turno.example.com"))).toEqual({
      address: "https://turno.example.com",
      code: null,
    });
  });

  test("a code that is too short or absurdly long is not a code", () => {
    expect(
      pairingFromLink(link("https://turno.example.com", "abc"))?.code,
    ).toBeNull();
    expect(
      pairingFromLink(link("https://turno.example.com", "z".repeat(500)))?.code,
    ).toBeNull();
  });

  test("another app's code, or a link with a path, is not ours", () => {
    expect(
      pairingFromLink("agenteschat://connect?url=https%3A%2F%2Fx.com"),
    ).toBeNull();
    expect(pairingFromLink("https://turno.example.com")).toBeNull();
    expect(
      pairingFromLink(
        "turno://connect/extra?url=https%3A%2F%2Fturno.example.com",
      ),
    ).toBeNull();
  });

  test("an address the app would refuse is not smuggled in through a code", () => {
    expect(pairingFromLink(link("http://turno.example.com"))).toBeNull();
    expect(
      pairingFromLink(link("https://user:secret@turno.example.com")),
    ).toBeNull();
  });
});

/*
 * THE CONNECT BUTTON (Iris's v3.1). The approved screen draws it off while the field is empty, and
 * on as soon as there is an address the app would accept. This is the rule that decides it, and the
 * screen reads it rather than keeping a second copy.
 */
describe("when the Connect button may be pressed", () => {
  test("an empty field leaves it off", () => {
    expect(connectEnabled("")).toBe(false);
    expect(connectEnabled("   ")).toBe(false);
  });

  test("an address the app accepts turns it on", () => {
    expect(connectEnabled("turno.minha-rede.ts.net")).toBe(true);
    expect(connectEnabled("https://turno.example.com")).toBe(true);
    expect(connectEnabled("  turno.minha-rede.ts.net  ")).toBe(true);
  });

  test("something the app would refuse keeps it off", () => {
    for (const given of [
      "não é um endereço",
      "ftp://turno.example.com",
      "https://user:secret@turno.example.com",
      "https://turno.example.com/qualquer/coisa",
      "http://turno.example.com",
    ])
      expect({ given, enabled: connectEnabled(given) }).toEqual({
        given,
        enabled: false,
      });
  });
});
