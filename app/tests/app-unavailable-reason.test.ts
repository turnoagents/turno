import { expect, test } from "bun:test";
import { appIsConnectable, connectingCase } from "@/lib/connections/setup";

/*
 * #373 review: an app the person cannot connect here has to be told in words about the app, not about
 * this deployment's machinery. The page said "Not available yet. An admin has to turn this on first."
 * — "turning on" is the deployment's own switch, and it promised an administrator even in an account
 * with one person in it.
 *
 * Two rules, both pure so they are pinned without a browser:
 *   appIsConnectable — whether Connect is drawn at all (the row exists, or the press may add it);
 *   connectingCase   — which of the three sentences is true when it is not drawn.
 */

test("Connect is drawn when the app is added, or when the press may add it", () => {
  expect(appIsConnectable({ added: true, selfEnable: false })).toBe(true);
  expect(appIsConnectable({ added: false, selfEnable: true })).toBe(true);
  expect(appIsConnectable({ added: false, selfEnable: false })).toBe(false);
  /* An older server says nothing: the old answer, no Connect on a row that is not there. */
  expect(appIsConnectable({ added: false })).toBe(false);
});

test("a connectable app has no sentence: the page draws its account row instead", () => {
  expect(
    connectingCase({ connectable: true, needsClient: false, needsKey: false }),
  ).toBeNull();
  // Even where a client is missing, a connectable app is not described as unavailable.
  expect(
    connectingCase({ connectable: true, needsClient: true, needsKey: false }),
  ).toBeNull();
});

test("a vendor that needs this deployment's client is named as not available yet", () => {
  expect(
    connectingCase({ connectable: false, needsClient: true, needsKey: false }),
  ).toBe("needs-client");
});

test("a vendor that takes a key says to paste the key", () => {
  expect(
    connectingCase({ connectable: false, needsClient: false, needsKey: true }),
  ).toBe("needs-key");
});

test("with nothing missing that anybody can supply, the app simply has no account here", () => {
  expect(
    connectingCase({ connectable: false, needsClient: false, needsKey: false }),
  ).toBe("blocked");
});
