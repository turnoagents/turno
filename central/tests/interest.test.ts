import { afterEach, describe, expect, test } from "bun:test";
import { mintSignalingToken } from "../../shared/signaling-token";
import {
  createInterestHandler,
  DEFAULT_INTEREST_NOTIFY_EMAIL,
  interestNotifyEmail,
  interestSubject,
} from "../src/interest/service";
import {
  type InterestSignupRecord,
  openInterestStore,
} from "../src/interest/store";

const SECRET = "test-central-interest-secret";

describe("central interest signups", () => {
  const stores: Array<ReturnType<typeof openInterestStore>> = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  test("records team and business interest with notified_at null and calls notifyInterest", async () => {
    const store = openInterestStore(":memory:");
    stores.push(store);
    const notified: Array<{ record: InterestSignupRecord; recipient: string }> =
      [];
    const handle = createInterestHandler({
      store,
      secret: SECRET,
      notifier: {
        notifyInterest(record, recipient) {
          notified.push({ record, recipient });
        },
      },
      now: () => Date.parse("2026-12-13T12:00:00.000Z"),
    });

    const { token } = mintSignalingToken({
      accountId: "acc-1",
      role: "computer",
      computerId: "comp-1",
      secret: SECRET,
      now: Date.parse("2026-12-13T12:00:00.000Z"),
    });

    const response = await handle(
      new Request("http://central.local/v1/interest", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "ana@empresa.com",
          segment: "retail",
          usage: "team",
          wantsBusiness: true,
        }),
      }),
    );

    expect(response?.status).toBe(201);
    const rows = store.list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      accountId: "acc-1",
      email: "ana@empresa.com",
      segment: "retail",
      usage: "team",
      wantsBusiness: true,
      notifiedAt: null,
    });
    expect(notified).toHaveLength(1);
    expect(notified[0]?.recipient).toBe(DEFAULT_INTEREST_NOTIFY_EMAIL);
    const first = rows[0];
    expect(first).toBeDefined();
    if (first) expect(interestSubject(first)).toBe("Interesse: empresa");
  });

  test("rejects unauthenticated requests and solo-without-business payloads", async () => {
    const store = openInterestStore(":memory:");
    stores.push(store);
    const handle = createInterestHandler({ store, secret: SECRET });

    const unauth = await handle(
      new Request("http://central.local/v1/interest", {
        method: "POST",
        body: JSON.stringify({ usage: "team", wantsBusiness: false }),
      }),
    );
    expect(unauth?.status).toBe(401);

    const { token } = mintSignalingToken({
      accountId: "acc-2",
      role: "computer",
      computerId: "comp-2",
      secret: SECRET,
    });
    const soloOnly = await handle(
      new Request("http://central.local/v1/interest", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ usage: "solo", wantsBusiness: false }),
      }),
    );
    expect(soloOnly?.status).toBe(400);
    expect(store.list()).toHaveLength(0);
  });

  test("TURNO_INTEREST_NOTIFY_EMAIL defaults to suporte@turnoagents.com and honors override", () => {
    expect(interestNotifyEmail({})).toBe("suporte@turnoagents.com");
    expect(
      interestNotifyEmail({
        TURNO_INTEREST_NOTIFY_EMAIL: "vendas@turnoagents.com",
      }),
    ).toBe("vendas@turnoagents.com");
    expect(interestSubject({ usage: "team", wantsBusiness: false })).toBe(
      "Interesse: time",
    );
  });
});
