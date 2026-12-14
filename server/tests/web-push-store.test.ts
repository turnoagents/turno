import { describe, expect, test } from "bun:test";
import type { Database } from "../src/db/client";
import { createDeliveryStore } from "../src/delivery/store";

/** The conflict path: the row exists and `setWhere` refused the update. */
function storeWithInsert(returned: unknown[], existing: unknown[]) {
  const database = {
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: async () => returned,
        }),
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => existing,
        }),
      }),
    }),
  } as unknown as Database;
  return createDeliveryStore(database);
}

const input = {
  ownerUserId: "owner-2",
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  p256dh: "new-key",
  auth: "new-auth",
};

describe("registering a browser subscription", () => {
  test("a different key pair on somebody else's endpoint is a conflict", async () => {
    const store = storeWithInsert([], [{ id: "existing" }]);
    await expect(store.registerWebSubscription(input)).rejects.toMatchObject({
      code: "push_endpoint_taken",
    });
  });

  test("the same key pair can move the subscription to the signed-in owner", async () => {
    const row = { id: "existing", ...input };
    const store = storeWithInsert([row], []);
    expect(await store.registerWebSubscription(input)).toEqual(row);
  });

  test("a conflict that vanished before the read is not reported as a takeover", async () => {
    const store = storeWithInsert([], []);
    await expect(store.registerWebSubscription(input)).rejects.toMatchObject({
      message: "Push subscription was not saved.",
    });
  });
});
