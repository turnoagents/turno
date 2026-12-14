import { expect, test } from "bun:test";
import {
  appIsConnectable,
  setupDestination,
  setupNeedOf,
  setupVerdict,
} from "@/lib/connections/setup";

/**
 * One rule for every screen: what an app still needs, who can type it, and where. The list, the
 * admin's Plugins page and the app's own page all read these three functions, so a row and the
 * page it opens cannot say different things about the same app.
 */
test("a key app needs its credential until one is saved", () => {
  const keyApp = { auth: "deployment-bearer" } as const;
  expect(setupNeedOf(keyApp, false)).toBe("credential");
  expect(setupNeedOf(keyApp, true)).toBe("none");
});

test("an OAuth app needs a client unless the deployment registers its own", () => {
  expect(setupNeedOf({ auth: "user-oauth", oneStep: false }, false)).toBe(
    "oauth-client",
  );
  expect(setupNeedOf({ auth: "user-oauth", oneStep: true }, false)).toBe(
    "none",
  );
  expect(setupNeedOf({ auth: "user-oauth" }, true)).toBe("none");
});

test("an app with no account, or no catalogue entry, needs nothing typed", () => {
  expect(setupNeedOf({ auth: "none" }, false)).toBe("none");
  expect(setupNeedOf({ auth: "builtin" }, false)).toBe("none");
  expect(setupNeedOf(undefined, false)).toBe("none");
});

test("configure belongs to whoever the server would let finish it", () => {
  const need = "oauth-client" as const;
  expect(setupVerdict({ connected: false, need, canConfigure: true })).toBe(
    "configure",
  );
  expect(setupVerdict({ connected: false, need, canConfigure: false })).toBe(
    "ask-admin",
  );
  expect(
    setupVerdict({ connected: true, need: "credential", canConfigure: true }),
  ).toBe("connected");
  expect(
    setupVerdict({ connected: false, need: "none", canConfigure: true }),
  ).toBe("press");
});

test("an app the one person of an account may add is drawn with a Connect before its row exists", () => {
  // The row exists: always connectable, whoever is reading.
  expect(appIsConnectable({ added: true })).toBe(true);
  // No row, and the server says this person may have it added (#373).
  expect(appIsConnectable({ added: false, selfEnable: true })).toBe(true);
  // No row and no permission: the page keeps saying an administrator has to turn it on.
  expect(appIsConnectable({ added: false, selfEnable: false })).toBe(false);
  // An older server that does not answer the field keeps the old rule.
  expect(appIsConnectable({ added: false })).toBe(false);
  expect(appIsConnectable({ added: false, selfEnable: undefined })).toBe(false);
});

test("a key app is set up on the admin's page in the team edition, and on the app's page in Solo", () => {
  expect(setupDestination("credential", "team")).toBe("admin");
  expect(setupDestination("credential", "personal")).toBe("app");
  // An OAuth client is pasted on the app's page, which owns that dialog in both editions.
  expect(setupDestination("oauth-client", "team")).toBe("app");
  expect(setupDestination("oauth-client", "personal")).toBe("app");
});
