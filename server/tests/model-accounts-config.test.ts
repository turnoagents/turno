import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelAccountsHermesFromEnv } from "../src/model-accounts/config";
import { modelAccountsRoot } from "../src/model-accounts/pool";

const home = "/Users/someone";

describe("model accounts Hermes runtime", () => {
  test("defaults to the platform runtime, never to the operator's ~/.hermes", () => {
    const resolved = modelAccountsHermesFromEnv({}, home);
    expect(resolved.source).toBe(`${home}/.openbot/hermes-runtime/src`);
    expect(resolved.source).not.toContain(".hermes/hermes-agent");
    expect(resolved.python).toBe("python3");
  });

  test("uses its own source variable, independent of the OAuth source", () => {
    const resolved = modelAccountsHermesFromEnv(
      {
        HERMES_MODEL_ACCOUNTS_SOURCE: "/opt/runtime/src",
        HERMES_OAUTH_SOURCE: "/Users/someone/.hermes/hermes-agent",
        HERMES_OAUTH_PYTHON: "/Users/someone/.hermes/venv/bin/python3",
      },
      home,
    );
    expect(resolved.source).toBe("/opt/runtime/src");
    expect(resolved.python).toBe("python3");
  });

  test("OAuth variables alone never reach the account pool", () => {
    const resolved = modelAccountsHermesFromEnv(
      {
        HERMES_OAUTH_SOURCE: "/Users/someone/.hermes/hermes-agent",
        HERMES_OAUTH_PYTHON: "/Users/someone/.hermes/venv/bin/python3",
      },
      home,
    );
    expect(JSON.stringify(resolved)).not.toContain("HERMES_OAUTH");
    expect(resolved.source).toBe(`${home}/.openbot/hermes-runtime/src`);
    expect(resolved.python).toBe("python3");
  });

  test("blank values fall back to the defaults", () => {
    const resolved = modelAccountsHermesFromEnv(
      { HERMES_MODEL_ACCOUNTS_SOURCE: "   ", HERMES_MODEL_ACCOUNTS_PYTHON: "" },
      home,
    );
    expect(resolved.source).toBe(`${home}/.openbot/hermes-runtime/src`);
    expect(resolved.python).toBe("python3");
  });

  test("the vault uses the persisted home when it exists, and a named directory wins", () => {
    expect(
      modelAccountsRoot({
        home,
        databaseUrl: "postgres://one",
        dataDirectory: tmpdir(),
      }),
    ).toBe(join(tmpdir(), "model-accounts"));
    expect(
      modelAccountsRoot({
        named: "  /mnt/accounts  ",
        home,
        databaseUrl: "postgres://one",
        dataDirectory: tmpdir(),
      }),
    ).toBe("/mnt/accounts");
  });

  test("without a persisted home, the old per-database home is kept", () => {
    const root = modelAccountsRoot({
      home,
      databaseUrl: "postgres://one",
      dataDirectory: "/definitely/not/here",
    });
    expect(root).toStartWith(join(home, ".openbot", "model-accounts"));
    expect(root).toBe(
      modelAccountsRoot({
        home,
        databaseUrl: "postgres://one",
        dataDirectory: "/definitely/not/here",
      }),
    );
  });

  test("explicit python is used as given", () => {
    const resolved = modelAccountsHermesFromEnv(
      {
        HERMES_MODEL_ACCOUNTS_PYTHON:
          "/Users/someone/.openbot/hermes-runtime/hermes/venv/bin/python3",
      },
      home,
    );
    expect(resolved.python).toBe(
      "/Users/someone/.openbot/hermes-runtime/hermes/venv/bin/python3",
    );
  });
});
