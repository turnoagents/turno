import { expect, test } from "bun:test";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

/**
 * The deployment says whether it has computers for Bots at all.
 *
 * The app reads `botComputers` on `/api/capabilities` before it asks about a computer: false is
 * what makes the Computer beside a conversation say there are none instead of calling routes that
 * are not mounted. A server that says nothing reads as having computers, as it did before the
 * field existed.
 */
function config() {
  return loadConfig(
    testEnvironment({
      GOOGLE_OAUTH_CLIENT_ID: undefined,
      GOOGLE_OAUTH_CLIENT_SECRET: undefined,
      BETTER_AUTH_SECRET: undefined,
      BETTER_AUTH_URL: undefined,
      INITIAL_ADMIN_EMAILS: undefined,
      OPENBOT_EDITION: "team",
      OPENBOT_SINGLE_USER: "true",
    }),
  );
}

async function botComputers(app: ReturnType<typeof createApp>) {
  const body = (await (await app.request("/api/capabilities")).json()) as {
    botComputers?: boolean;
  };
  return body.botComputers;
}

test("no computer gateway answers false; a gateway answers true", async () => {
  expect(await botComputers(createApp(config()))).toBe(false);

  const args: unknown[] = Array(35).fill(undefined);
  args[0] = config();
  // Only the capability is read here; the routes stay unmounted without a policy.
  args[7] = {};
  expect(
    await botComputers(createApp(...(args as Parameters<typeof createApp>))),
  ).toBe(true);
});
