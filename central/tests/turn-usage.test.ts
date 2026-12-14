import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { createTurnService } from "../src/turn/service";
import {
  ingestCoturnLine,
  ingestCoturnLog,
  issueTurnCredential,
  nextUtcMidnight,
  openTurnUsageStore,
  parsePeerUsageLine,
  TURN_DAILY_LIMIT_BYTES,
  turnAllowance,
} from "../src/turn/usage";

const SECRET = "turn-test-secret-0123456789";
const COLLECTOR = "collector-test-secret-0123456789";
const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);

const line = (
  device: string,
  rb: number,
  sb: number,
  usernameExpiry = 1_795_777_830,
) =>
  `session 009000000000000001: peer usage: realm=<turnoagents.com>, username=<${usernameExpiry}:${device}>, rp=3, rb=${rb}, sp=3, sb=${sb}`;

function store() {
  return openTurnUsageStore(":memory:");
}

describe("coturn peer usage", () => {
  test("parses the device and the bytes in both directions", () => {
    const parsed = parsePeerUsageLine(line("phone-1", 300, 400));
    expect(parsed).not.toBeNull();
    expect(parsed?.deviceId).toBe("phone-1");
    expect(parsed?.bytes).toBe(700);
    expect(parsed?.lineHash).toHaveLength(64);
  });

  test("ignores other lines and malformed usage without guessing", () => {
    expect(parsePeerUsageLine("session: something else")).toBeNull();
    expect(parsePeerUsageLine("peer usage: username=<> rb=1 sb=2")).toBeNull();
    expect(
      parsePeerUsageLine("peer usage: username=<123:phone:1> rb=1 sb=2"),
    ).toBeNull();
    expect(
      parsePeerUsageLine("peer usage: username=<123:phone-1> rb=x sb=2"),
    ).toBeNull();
  });

  test("counts once per log line, even when the file is replayed", () => {
    const usage = store();
    const first = ingestCoturnLine(usage, line("phone-1", 300, 400), NOW);
    const second = ingestCoturnLine(usage, line("phone-1", 300, 400), NOW);
    expect(first).toMatchObject({
      ok: true,
      deviceId: "phone-1",
      duplicate: false,
    });
    expect(second).toMatchObject({ ok: true, duplicate: true });
    expect(usage.bytes("phone-1", "2026-11-27")).toBe(700);
    usage.close();
  });

  test("sums a log and keeps devices apart", () => {
    const usage = store();
    const result = ingestCoturnLog(
      usage,
      [
        line("phone-1", 1, 2),
        line("phone-1", 3, 4),
        line("phone-2", 10, 0),
      ].join("\n"),
      NOW,
    );
    expect(result.ingested).toBe(3);
    expect(usage.bytes("phone-1", "2026-11-27")).toBe(10);
    expect(usage.bytes("phone-2", "2026-11-27")).toBe(10);
    usage.close();
  });
});

describe("the 50 GB daily allowance", () => {
  test("issues a credential below the limit and refuses at it", () => {
    const usage = store();
    expect(
      usage.add({
        deviceId: "phone-1",
        day: "2026-11-27",
        bytes: TURN_DAILY_LIMIT_BYTES - 1,
        lineHash: "under",
        at: new Date(NOW).toISOString(),
      }),
    ).toBe(true);
    const under = issueTurnCredential({
      store: usage,
      secret: SECRET,
      deviceId: "phone-1",
      now: NOW,
    });
    expect(under.ok).toBe(true);
    if (under.ok) {
      expect(under.value.username).toBe(
        `${Math.floor(NOW / 1000) + 600}:phone-1`,
      );
      expect(under.value.credential).toBe(
        createHmac("sha1", SECRET)
          .update(under.value.username)
          .digest("base64"),
      );
      expect(under.value.usedBytes).toBe(TURN_DAILY_LIMIT_BYTES - 1);
    }

    usage.add({
      deviceId: "phone-1",
      day: "2026-11-27",
      bytes: 1,
      lineHash: "at-limit",
      at: new Date(NOW).toISOString(),
    });
    const atLimit = issueTurnCredential({
      store: usage,
      secret: SECRET,
      deviceId: "phone-1",
      now: NOW,
    });
    expect(atLimit.ok).toBe(false);
    if (!atLimit.ok) {
      expect(atLimit.status).toBe(429);
      expect(atLimit.code).toBe("turn_daily_limit");
      expect(atLimit.message).toContain("ligação direta continua");
      expect(atLimit.usedBytes).toBe(TURN_DAILY_LIMIT_BYTES);
      expect(atLimit.retryAt).toBe(nextUtcMidnight(NOW));
    }
    usage.close();
  });

  test("the limit is per device, and the next UTC day starts clean", () => {
    const usage = store();
    usage.add({
      deviceId: "phone-1",
      day: "2026-11-27",
      bytes: TURN_DAILY_LIMIT_BYTES,
      lineHash: "full",
      at: new Date(NOW).toISOString(),
    });
    usage.add({
      deviceId: "phone-2",
      day: "2026-11-27",
      bytes: 1,
      lineHash: "other",
      at: new Date(NOW).toISOString(),
    });
    expect(
      issueTurnCredential({
        store: usage,
        secret: SECRET,
        deviceId: "phone-1",
        now: NOW,
      }).ok,
    ).toBe(false);
    expect(
      issueTurnCredential({
        store: usage,
        secret: SECRET,
        deviceId: "phone-2",
        now: NOW,
      }).ok,
    ).toBe(true);

    const tomorrow = NOW + 24 * 60 * 60 * 1000;
    expect(
      issueTurnCredential({
        store: usage,
        secret: SECRET,
        deviceId: "phone-1",
        now: tomorrow,
      }).ok,
    ).toBe(true);
    usage.close();
  });

  test("the allowance view names the limit and the reset", () => {
    const usage = store();
    const view = turnAllowance(usage, "phone-1", NOW);
    expect(view).toEqual({
      deviceId: "phone-1",
      day: "2026-11-27",
      usedBytes: 0,
      limitBytes: TURN_DAILY_LIMIT_BYTES,
      exhausted: false,
      retryAt: "2026-11-28T00:00:00.000Z",
    });
    usage.close();
  });
});

describe("the central endpoints", () => {
  function service(
    usage: ReturnType<typeof store>,
    turnSecret: string | undefined = SECRET,
  ) {
    return createTurnService({
      store: usage,
      ...(turnSecret ? { turnSecret } : {}),
      collectorSecret: COLLECTOR,
      now: () => NOW,
      authenticate: async (request) =>
        request.headers.get("authorization") === "Bearer app-token" &&
        request.headers.get("x-turno-device")
          ? { deviceId: request.headers.get("x-turno-device") as string }
          : null,
    });
  }

  test("without a TURN secret the credential route is unavailable", async () => {
    const usage = store();
    const handle = service(usage, "");
    const response = await handle(
      new Request("http://central/v1/turn/credentials", {
        method: "POST",
        headers: {
          authorization: "Bearer app-token",
          "x-turno-device": "phone-1",
        },
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "turn_unavailable" });
    usage.close();
  });

  test("the collector route applies the limit to the credential route", async () => {
    const usage = store();
    const handle = service(usage);
    const collect = await handle(
      new Request("http://central/internal/turn/usage", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-turn-collector-secret": COLLECTOR,
        },
        body: JSON.stringify({
          lines: [line("phone-1", TURN_DAILY_LIMIT_BYTES / 2, 0)],
        }),
      }),
    );
    expect(collect.status).toBe(200);
    expect(await collect.json()).toMatchObject({ ingested: 1, ignored: 0 });

    const first = await handle(
      new Request("http://central/v1/turn/credentials", {
        method: "POST",
        headers: {
          authorization: "Bearer app-token",
          "x-turno-device": "phone-1",
        },
      }),
    );
    expect(first.status).toBe(200);

    await handle(
      new Request("http://central/internal/turn/usage", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-turn-collector-secret": COLLECTOR,
        },
        body: JSON.stringify({
          lines: [line("phone-1", TURN_DAILY_LIMIT_BYTES / 2 + 1, 0)],
        }),
      }),
    );
    const refused = await handle(
      new Request("http://central/v1/turn/credentials", {
        method: "POST",
        headers: {
          authorization: "Bearer app-token",
          "x-turno-device": "phone-1",
        },
      }),
    );
    expect(refused.status).toBe(429);
    const body = (await refused.json()) as {
      code: string;
      message: string;
      retryAt: string;
    };
    expect(body.code).toBe("turn_daily_limit");
    expect(body.message).toContain("ligação direta continua");
    expect(body.retryAt).toBe("2026-11-28T00:00:00.000Z");

    const other = await handle(
      new Request("http://central/v1/turn/credentials", {
        method: "POST",
        headers: {
          authorization: "Bearer app-token",
          "x-turno-device": "phone-2",
        },
      }),
    );
    expect(other.status).toBe(200);
    usage.close();
  });

  test("the collector route refuses a wrong secret and the credential route needs auth", async () => {
    const usage = store();
    const handle = service(usage);
    const wrong = await handle(
      new Request("http://central/internal/turn/usage", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-turn-collector-secret": "wrong",
        },
        body: JSON.stringify({ lines: [] }),
      }),
    );
    expect(wrong.status).toBe(401);

    const noAuth = await handle(
      new Request("http://central/v1/turn/credentials", { method: "POST" }),
    );
    expect(noAuth.status).toBe(401);
    usage.close();
  });
});
