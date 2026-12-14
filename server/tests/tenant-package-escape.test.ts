// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the test is about literal ${NAME} text in package files.
import { describe, expect, test } from "bun:test";
import { expandEnvironment } from "../src/tenant-package";

describe("expandEnvironment escape", () => {
  test("$${NAME} stays literal and is not looked up", () => {
    expect(expandEnvironment("a $${name} b", "skills.yaml", {})).toBe(
      "a ${name} b",
    );
    expect(
      expandEnvironment("$${HERMES_HOME:-~/.hermes}/.env", "skills.yaml", {
        HERMES_HOME: "/x",
      }),
    ).toBe("${HERMES_HOME:-~/.hermes}/.env");
  });
  test("${NAME} still resolves and an unset name still fails", () => {
    expect(expandEnvironment("${A}", "f", { A: "1" })).toBe("1");
    expect(() => expandEnvironment("${B}", "f", {})).toThrow();
  });
});
