import { describe, expect, test } from "bun:test";
import {
  browserStartFailure,
  DEFAULT_BROWSER_START_TIMEOUT_MS,
} from "../src/browser-start";

describe("a browser that did not start in time", () => {
  test("is said in Portuguese, naming the budget in seconds", () => {
    const timeout = Object.assign(new Error("Timeout 60000ms exceeded"), {
      name: "TimeoutError",
    });
    const said = browserStartFailure(timeout, 60_000);
    expect(said.message).toBe(
      "O navegador não abriu em 60 segundos nesta máquina. Tente de novo em instantes.",
    );
  });

  test("keeps a different failure's own words", () => {
    const broken = new Error("Executable doesn't exist");
    expect(browserStartFailure(broken, 60_000)).toBe(broken);
    expect(browserStartFailure("not an error", 60_000).message).toBe(
      "not an error",
    );
  });

  test("the default is long enough for a cold browser on a busy machine", () => {
    expect(DEFAULT_BROWSER_START_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
  });
});
