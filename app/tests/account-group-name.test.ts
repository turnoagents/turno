import { describe, expect, test } from "bun:test";
import { brandName, markIdOf, providerName } from "@/lib/accounts/catalogue";

/*
 * THE HEADER OF A GROUP OF ACCOUNTS (CEO 15/11, #130). It drew "commandcode" — the server's own
 * machine name, lowercase, with no mark — because the vendor had no entry in the lists that turn a
 * provider into something a person reads. Every other group showed a name and its logo.
 */
const t = ((key: string) =>
  ({
    "CommandCode (Claude models)": "CommandCode (modelos Claude)",
  })[key] ?? key) as never;

const provider = (vendor: string, label: string) =>
  ({ vendor, label }) as never;

describe("the name on a group of accounts", () => {
  test("CommandCode is written as the product writes it", () => {
    expect(providerName(provider("commandcode", "commandcode"), t)).toBe(
      "CommandCode",
    );
    expect(brandName(provider("commandcode", "commandcode"), t)).toBe(
      "CommandCode",
    );
  });

  test("it has a mark, so the header carries a logo like every other group", () => {
    expect(markIdOf("commandcode")).toBe("commandcode");
  });

  test("the Claude-models variant still says which models it serves", () => {
    expect(
      providerName(provider("commandcode-anthropic", "commandcode"), t),
    ).toBe("CommandCode (modelos Claude)");
  });

  test("a vendor nobody named keeps the server's label rather than an invented one", () => {
    expect(providerName(provider("acme", "ACME Cloud"), t)).toBe("ACME Cloud");
    expect(brandName(provider("acme", "ACME Cloud"), t)).toBe("ACME Cloud");
  });
});
