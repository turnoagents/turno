import { expect, test } from "bun:test";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import type { WorkspaceMode } from "../src/workspace-mode";
import { testEnvironment } from "./support/environment";
import { TEST_INSTALL_TOKEN, withInstall } from "./support/install";

test("the mounted mode is read by capabilities and prevents team API use", async () => {
  let mode: WorkspaceMode = "company";
  const config = loadConfig(
    testEnvironment({
      GOOGLE_OAUTH_CLIENT_ID: undefined,
      GOOGLE_OAUTH_CLIENT_SECRET: undefined,
      BETTER_AUTH_SECRET: undefined,
      BETTER_AUTH_URL: undefined,
      INITIAL_ADMIN_EMAILS: undefined,
      OPENBOT_EDITION: "team",
      OPENBOT_SINGLE_USER: "true",
      OPENBOT_INSTALL_TOKEN: TEST_INSTALL_TOKEN,
      AGENT_COMPUTER_URL: "http://127.0.0.1:7000",
      // One person, one computer, stated the way the edition requires (#405, S-01).
      ALLOW_SHARED_COMPUTER: "1",
    }),
  );
  const args: unknown[] = Array(35).fill(undefined);
  args[0] = config;
  args[34] = {
    workspaceMode: {
      store: {
        get: async () => mode,
        set: async (value: WorkspaceMode) => {
          mode = value;
        },
      },
      onChanged: async () => {},
    },
  };
  const app = withInstall(createApp(...(args as Parameters<typeof createApp>)));
  expect(
    (
      (await (await app.request("/api/capabilities")).json()) as {
        workspaceMode: string;
      }
    ).workspaceMode,
  ).toBe("company");
  const changed = await app.request("/api/admin/workspace-mode", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode: "solo" }),
  });
  expect(changed.status).toBe(200);
  expect(
    (
      (await (await app.request("/api/capabilities")).json()) as {
        workspaceMode: string;
      }
    ).workspaceMode,
  ).toBe("solo");
  expect(
    (await app.request("/api/auth/sign-in/sso", { method: "POST" })).status,
  ).toBe(403);
});
