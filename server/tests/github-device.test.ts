import { describe, expect, test } from "bun:test";
import {
  openGithubDeviceFlow,
  pollGithubDeviceFlow,
  sealGithubDeviceFlow,
  startGithubDeviceFlow,
} from "../src/identity/github-device";
import { refreshGithubUserToken } from "../src/identity/github-user-token";

const KEY = Buffer.alloc(32, 7).toString("base64");

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

describe("GitHub device flow (#571)", () => {
  test("asks GitHub for a code with the public client id and offline_access only", async () => {
    let seen: { url: string; body: unknown } | undefined;
    const started = await startGithubDeviceFlow(
      { clientId: "client-public" },
      (async (url: string | URL | Request, init?: RequestInit) => {
        seen = { url: String(url), body: JSON.parse(String(init?.body)) };
        return json({
          device_code: "device-secret",
          user_code: "WDJB-MJHT",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        });
      }) as typeof fetch,
    );

    expect(seen?.url).toBe("https://github.com/login/device/code");
    expect(seen?.body).toEqual({
      client_id: "client-public",
      scope: "offline_access",
    });
    expect(started).toEqual({
      deviceCode: "device-secret",
      userCode: "WDJB-MJHT",
      verificationUri: "https://github.com/login/device",
      expiresIn: 900,
      interval: 5,
    });
  });

  test("reports a disabled app with its own code", async () => {
    await expect(
      startGithubDeviceFlow({ clientId: "client-public" }, (async () =>
        json({ error: "device_flow_disabled" })) as typeof fetch),
    ).rejects.toMatchObject({ code: "device_flow_disabled" });
  });

  test("polls through pending, slow_down and a connected token pair", async () => {
    const answers = [
      json({ error: "authorization_pending" }),
      json({ error: "slow_down" }),
      json({
        access_token: "ghu-access",
        expires_in: 28800,
        refresh_token: "ghr-refresh",
        refresh_token_expires_in: 15897600,
      }),
    ];
    let index = 0;
    const fetchImpl = (async () => answers[index++]) as typeof fetch;

    expect(
      await pollGithubDeviceFlow(
        { clientId: "client-public", deviceCode: "device-secret" },
        fetchImpl,
      ),
    ).toEqual({ status: "pending" });
    expect(
      await pollGithubDeviceFlow(
        { clientId: "client-public", deviceCode: "device-secret" },
        fetchImpl,
      ),
    ).toEqual({ status: "slow_down" });
    const connected = await pollGithubDeviceFlow(
      { clientId: "client-public", deviceCode: "device-secret" },
      fetchImpl,
      new Date("2026-11-30T12:00:00.000Z"),
    );
    expect(connected.status).toBe("connected");
    if (connected.status !== "connected") throw new Error("expected tokens");
    expect(connected.tokens.accessToken).toBe("ghu-access");
    expect(connected.tokens.refreshToken).toBe("ghr-refresh");
    expect(connected.tokens.expiresAt).toBe("2026-11-30T20:00:00.000Z");
  });

  test("a sealed flow opens only for its own content and lifetime", async () => {
    const flow = {
      userId: "person-1",
      deviceCode: "device-secret",
      interval: 5,
      expiresAt: "2026-11-30T12:15:00.000Z",
    };
    const sealed = await sealGithubDeviceFlow(flow, KEY);
    expect(sealed).not.toContain("device-secret");
    expect(
      await openGithubDeviceFlow(
        sealed,
        KEY,
        new Date("2026-11-30T12:00:00.000Z"),
      ),
    ).toEqual(flow);
    expect(
      await openGithubDeviceFlow(
        sealed,
        KEY,
        new Date("2026-11-30T12:15:01.000Z"),
      ),
    ).toBeNull();
    expect(
      await openGithubDeviceFlow(
        sealed,
        Buffer.alloc(32, 9).toString("base64"),
      ),
    ).toBeNull();
  });
});

describe("refreshing a device-flow token (#571)", () => {
  test("omits the client secret, which GitHub does not require for device-flow tokens", async () => {
    let body: unknown;
    const rotated = await refreshGithubUserToken(
      {
        clientId: "client-public",
        token: {
          accessToken: "ghu-old",
          refreshToken: "ghr-old",
          expiresAt: "2026-11-30T11:00:00.000Z",
          refreshTokenExpiresAt: "2027-05-30T11:00:00.000Z",
        },
      },
      (async (_url: string | URL | Request, init?: RequestInit) => {
        body = JSON.parse(String(init?.body));
        return json({
          access_token: "ghu-new",
          expires_in: 28800,
          refresh_token: "ghr-new",
          refresh_token_expires_in: 15897600,
        });
      }) as typeof fetch,
      new Date("2026-11-30T12:00:00.000Z"),
    );

    expect(body).toEqual({
      client_id: "client-public",
      grant_type: "refresh_token",
      refresh_token: "ghr-old",
    });
    expect(rotated.accessToken).toBe("ghu-new");
    expect(rotated.refreshToken).toBe("ghr-new");
  });

  test("still sends the secret when the app has one", async () => {
    let body: unknown;
    await refreshGithubUserToken(
      {
        clientId: "client-id",
        clientSecret: "client-secret",
        token: {
          accessToken: "ghu-old",
          refreshToken: "ghr-old",
          expiresAt: null,
          refreshTokenExpiresAt: null,
        },
      },
      (async (_url: string | URL | Request, init?: RequestInit) => {
        body = JSON.parse(String(init?.body));
        return json({ access_token: "ghu-new", expires_in: 28800 });
      }) as typeof fetch,
    );
    expect(body).toMatchObject({ client_secret: "client-secret" });
  });
});
