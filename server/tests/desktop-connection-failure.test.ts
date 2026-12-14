import { afterEach, beforeEach, expect, test } from "bun:test";
import { EventType } from "@ag-ui/client";
import { Hono } from "hono";
import { firstValueFrom, of, throwError } from "rxjs";
import {
  clearDesktopConnectionFailure,
  isModelAuthenticationError,
  mountDesktopConnectionFailure,
  observeModelConnection,
  recordDesktopConnectionFailure,
} from "../src/desktop-connection-failure";

function clearFailures() {
  for (const connection of ["model", "intelligence", "organization"] as const)
    clearDesktopConnectionFailure(connection);
}
beforeEach(clearFailures);
afterEach(clearFailures);

function endpoint() {
  const app = new Hono();
  mountDesktopConnectionFailure(app, "native-session-token");
  return {
    app,
    read: () =>
      app.request("/api/desktop/connection-failure", {
        headers: { "x-openbot-desktop-host-token": "native-session-token" },
      }),
  };
}

test("only the native session token can read typed failures; reads retain no error details", async () => {
  const { app, read } = endpoint();
  recordDesktopConnectionFailure({
    connection: "model",
    code: "provider_authentication_failed",
  });
  expect((await app.request("/api/desktop/connection-failure")).status).toBe(
    401,
  );
  const response = await read();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    connection: "model",
    code: "provider_authentication_failed",
  });
});

test("typed provider failures trigger refresh and successful model output clears only model failure", async () => {
  const { read } = endpoint();
  await firstValueFrom(
    observeModelConnection(
      of({
        type: EventType.RUN_ERROR,
        code: "OPENBOT_MODEL_AUTH_REQUIRED",
        message: "provider authentication failed",
      }),
    ),
  );
  recordDesktopConnectionFailure({
    connection: "intelligence",
    code: "intelligence_authentication_failed",
  });
  expect(await (await read()).json()).toMatchObject({ connection: "model" });
  await firstValueFrom(
    observeModelConnection(
      of({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "result",
        delta: "Authenticated model reply",
      }),
    ),
  );
  expect(await (await read()).json()).toMatchObject({
    connection: "intelligence",
  });
});

function providerError(statusCode: number, cause?: Error) {
  return Object.assign(
    new Error("provider detail must not enter native status", { cause }),
    {
      name: "AI_APICallError",
      statusCode,
    },
  );
}

function explicitAuthenticationError() {
  return Object.assign(new Error("provider authentication failed"), {
    name: "OpenBotModelAuthenticationError",
  });
}

test("HTTP status and error prose from unrelated services are not model authentication", () => {
  expect(
    isModelAuthenticationError(
      Object.assign(new Error("401 model unauthorized"), { statusCode: 401 }),
    ),
  ).toBe(false);
  for (const statusCode of [400, 403, 404, 429, 500]) {
    const error = providerError(statusCode);
    expect(isModelAuthenticationError(error)).toBe(false);
    expect(
      isModelAuthenticationError(
        new Error("wrapped provider issue", { cause: error }),
      ),
    ).toBe(false);
  }
});

test("provider 401 and explicit authentication markers survive SDK wrapping", () => {
  for (const error of [providerError(401), explicitAuthenticationError()]) {
    expect(isModelAuthenticationError(error)).toBe(true);
    expect(
      isModelAuthenticationError(
        new Error("wrapped provider issue", { cause: error }),
      ),
    ).toBe(true);
  }
  expect(
    isModelAuthenticationError(
      providerError(403, explicitAuthenticationError()),
    ),
  ).toBe(true);
});

test.each([
  ["provider 403 permission denial", providerError(403), false],
  [
    "wrapped provider 403 permission denial",
    new Error("wrapped provider issue", { cause: providerError(403) }),
    false,
  ],
  ["provider 401 invalid credentials", providerError(401), true],
  ["explicit authentication failure", explicitAuthenticationError(), true],
] as const)(
  "model observation preserves %s without guessing authentication",
  async (_label, error, requiresAuthentication) => {
    const { read } = endpoint();
    await expect(
      firstValueFrom(observeModelConnection(throwError(() => error))),
    ).rejects.toBe(error);
    expect(await (await read()).json()).toEqual(
      requiresAuthentication
        ? {
            connection: "model",
            code: "provider_authentication_failed",
          }
        : null,
    );
  },
);

/*
 * #2663: the native watcher holds this read for up to 25 s instead of asking every two seconds. A
 * refusal recorded while it waits answers it at once; an empty answer leaves at the end of the
 * wait, with the header that says it was held; a client that hangs up releases the wait.
 */
test("a held connection read answers the moment a failure is recorded (#2663)", async () => {
  const { app } = endpoint();
  let answered = false;
  const held = app
    .request("/api/desktop/connection-failure?wait=5", {
      headers: { "x-openbot-desktop-host-token": "native-session-token" },
    })
    .then((response) => {
      answered = true;
      return response;
    });
  await Bun.sleep(50);
  expect(answered).toBe(false);
  recordDesktopConnectionFailure({
    connection: "model",
    code: "provider_authentication_failed",
  });
  const response = await held;
  expect(response.headers.get("openbot-long-poll")).toBe("25");
  expect(await response.json()).toEqual({
    connection: "model",
    code: "provider_authentication_failed",
  });
});

test("a held connection read answers empty at the end of its wait (#2663)", async () => {
  const { app } = endpoint();
  const started = Date.now();
  const response = await app.request(
    "/api/desktop/connection-failure?wait=0.05",
    { headers: { "x-openbot-desktop-host-token": "native-session-token" } },
  );
  const elapsed = Date.now() - started;
  expect(elapsed).toBeGreaterThanOrEqual(40);
  expect(elapsed).toBeLessThan(1_000);
  expect(response.headers.get("openbot-long-poll")).toBe("25");
  expect(await response.json()).toBeNull();
});

test("a held connection read lets go when the client disconnects (#2663)", async () => {
  const { app } = endpoint();
  const controller = new AbortController();
  const request = new Request(
    "http://localhost/api/desktop/connection-failure?wait=5",
    {
      headers: { "x-openbot-desktop-host-token": "native-session-token" },
      signal: controller.signal,
    },
  );
  const started = Date.now();
  setTimeout(() => controller.abort(), 50);
  const response = await app.request(request);
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(await response.json()).toBeNull();
});
