import { expect, test } from "bun:test";
import { ComputerUnavailableError } from "../src/computer/client";
import { CONTROL_READ_TIMEOUT_MS, withTimeout } from "../src/computer/routes";

/*
 * #681/#694 — the control read must not hold the HTTP connection for the computer's own timeouts.
 * The route uses this helper with a 1.5 s deadline; the promise that loses the race keeps its own
 * client timeout, but the app's connection is released and gets the error shape it knows.
 */

test("the control read deadline is 1.5 s", () => {
  expect(CONTROL_READ_TIMEOUT_MS).toBe(1_500);
});

test("a slow control read becomes an unavailable computer", async () => {
  const started = Date.now();
  await expect(
    withTimeout(new Promise(() => undefined), 25),
  ).rejects.toBeInstanceOf(ComputerUnavailableError);
  expect(Date.now() - started).toBeGreaterThanOrEqual(20);
});

test("a prompt control read passes through", async () => {
  expect(await withTimeout(Promise.resolve("state"), 25)).toBe("state");
});
