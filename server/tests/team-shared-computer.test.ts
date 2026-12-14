import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";

/**
 * #405, S-01 — the team edition refuses a shared computer.
 *
 * `AGENT_COMPUTER_URL` alone falls into `provider: "shared"`, which gives every Bot one filesystem:
 * in the team edition, person B's agent reads what person A's wrote. This is the deployment
 * production runs today, so the refusal has to be at boot and name the variable, with
 * `ALLOW_SHARED_COMPUTER=1` as the explicit acknowledgment for a deployment that accepts it.
 */

/** The smallest environment this deployment loads with: config refuses to boot without Intelligence. */
const BASE = {
  DATABASE_URL: "postgres://openbot:openbot@127.0.0.1:5432/openbot",
  KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  INTELLIGENCE_API_URL: "http://localhost:7100",
  INTELLIGENCE_GATEWAY_WS_URL: "ws://localhost:7103",
  INTELLIGENCE_API_KEY: "tenant-api-key",
  OPENBOT_PASSWORD_AUTH: "true",
  BETTER_AUTH_SECRET: "a-long-enough-local-development-auth-secret",
  BETTER_AUTH_URL: "http://localhost:3001",
  INITIAL_ADMIN_EMAILS: "admin@openbot.test",
};

/** The smallest environment a team deployment loads with. */
function team(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...BASE,
    OPENBOT_EDITION: "team",
    AGENT_COMPUTER_URL: "http://127.0.0.1:4100",
    ...extra,
  };
}

describe("the team edition and a shared computer", () => {
  test("it refuses to start, with the sentence about reading each other's files", () => {
    expect(() => loadConfig(team())).toThrow(
      /computador compartilhado deixa as pessoas lerem os arquivos umas das outras/i,
    );
  });

  test("the refusal names the way out", () => {
    expect(() => loadConfig(team())).toThrow(/ALLOW_SHARED_COMPUTER=1/);
  });

  test("ALLOW_SHARED_COMPUTER=1 lets it start, and says the provider is shared", () => {
    const config = loadConfig(team({ ALLOW_SHARED_COMPUTER: "1" }));
    expect(config.computer?.provider).toBe("shared");
  });

  test("a computer per person is not refused", () => {
    const config = loadConfig(
      team({
        COMPUTER_PROVIDER: "docker",
        COMPUTER_SUPERVISOR_URL: "http://127.0.0.1:2375",
        AGENT_COMPUTER_URL: "",
      }),
    );
    expect(config.computer?.provider).toBe("docker");
  });

  test("a deployment with no computer at all is not refused", () => {
    const config = loadConfig(team({ AGENT_COMPUTER_URL: "" }));
    expect(config.computer).toBeUndefined();
  });

  test("the personal edition is unchanged: one computer, nobody signing in", () => {
    // The personal edition already REQUIRES the shared computer, so this is the path it has always
    // taken; the team check must not have made it refuse.
    const personal = { ...BASE };
    // The personal edition is nobody signing in: password auth and a session URL are refused there.
    for (const key of [
      "OPENBOT_PASSWORD_AUTH",
      "BETTER_AUTH_SECRET",
      "BETTER_AUTH_URL",
      "INITIAL_ADMIN_EMAILS",
    ])
      delete (personal as Record<string, string>)[key];
    const config = loadConfig({
      ...personal,
      OPENBOT_EDITION: "personal",
      OPENBOT_SINGLE_USER: "true",
      AGENT_COMPUTER_URL: "http://127.0.0.1:4100",
    });
    expect(config.computer?.provider).toBe("shared");
    expect(config.edition).toBe("personal");
  });
});
