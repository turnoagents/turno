import { describe, expect, test } from "bun:test";
import { mintSignalingToken } from "../../shared/signaling-token";
import { createComputersHandler } from "../src/computers/service";
import { openComputerStore } from "../src/computers/store";

const SECRET = "account-signing-secret-test-0123456789";
const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
const KEY = {
  kty: "EC",
  crv: "P-256",
  x: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  y: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
};

function token(
  accountId: string,
  role: "computer" | "phone",
  id = role === "computer" ? "mac-1" : "phone-1",
): string {
  return mintSignalingToken({
    accountId,
    secret: SECRET,
    role,
    ...(role === "computer" ? { computerId: id } : { deviceId: id }),
    now: NOW,
  }).token;
}

function request(
  method: "GET" | "POST",
  accountId: string,
  role: "computer" | "phone",
  body?: unknown,
): Request {
  return new Request("http://central/v1/computers", {
    method,
    headers: {
      authorization: `Bearer ${token(accountId, role)}`,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("the account's computer list", () => {
  test("the computer registers its public key and the phone reads it", async () => {
    const store = openComputerStore(":memory:");
    const handle = createComputersHandler({
      store,
      secret: SECRET,
      now: () => NOW,
    });
    const registered = await handle(
      request("POST", "account-1", "computer", {
        name: "Mac do Fulano",
        publicKeyJwk: KEY,
      }),
    );
    expect(registered?.status).toBe(200);
    expect(JSON.stringify(await registered?.json())).not.toContain(KEY.x);

    const listed = await handle(request("GET", "account-1", "phone"));
    expect(listed?.status).toBe(200);
    const body = (await listed?.json()) as {
      computers: Array<{
        computerId: string;
        name: string;
        publicKeyJwk: unknown;
      }>;
    };
    expect(body.computers).toHaveLength(1);
    expect(body.computers[0]).toMatchObject({
      computerId: "mac-1",
      name: "Mac do Fulano",
      publicKeyJwk: KEY,
    });

    const other = await handle(request("GET", "account-2", "phone"));
    expect((await other?.json()) as { computers: unknown[] }).toEqual({
      computers: [],
    });
    store.close();
  });

  test("a phone cannot register a computer", async () => {
    const store = openComputerStore(":memory:");
    const handle = createComputersHandler({
      store,
      secret: SECRET,
      now: () => NOW,
    });
    const refused = await handle(
      request("POST", "account-1", "phone", {
        name: "Fake",
        publicKeyJwk: KEY,
      }),
    );
    expect(refused?.status).toBe(403);
    expect(store.list("account-1")).toEqual([]);
    store.close();
  });

  test("refuses a private key, a malformed key and an empty name", async () => {
    const store = openComputerStore(":memory:");
    const handle = createComputersHandler({
      store,
      secret: SECRET,
      now: () => NOW,
    });
    for (const body of [
      { name: "Mac", publicKeyJwk: { ...KEY, d: "secret" } },
      { name: "Mac", publicKeyJwk: { ...KEY, x: "short" } },
      { name: "", publicKeyJwk: KEY },
    ]) {
      const refused = await handle(
        request("POST", "account-1", "computer", body),
      );
      expect(refused?.status).toBe(422);
    }
    store.close();
  });

  test("a key rotation updates the list; the phone's TOFU detects the change", async () => {
    const store = openComputerStore(":memory:");
    const handle = createComputersHandler({
      store,
      secret: SECRET,
      now: () => NOW,
    });
    await handle(
      request("POST", "account-1", "computer", {
        name: "Mac",
        publicKeyJwk: KEY,
      }),
    );
    const rotated = {
      ...KEY,
      x: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
    };
    await handle(
      request("POST", "account-1", "computer", {
        name: "Mac",
        publicKeyJwk: rotated,
      }),
    );
    const body = (await (
      await handle(request("GET", "account-1", "phone"))
    )?.json()) as { computers: Array<{ publicKeyJwk: { x: string } }> };
    expect(body.computers[0]?.publicKeyJwk.x).toBe(rotated.x);
    expect(body.computers[0]?.publicKeyJwk.x).not.toBe(KEY.x);
    store.close();
  });
});

describe("the computer leaves the account's list", () => {
  function removing(
    accountId: string,
    role: "computer" | "phone",
    id: string,
  ): Request {
    return new Request(
      `http://central/v1/computers/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${token(accountId, role, id)}` },
      },
    );
  }

  test("the computer's own token removes it and the phone's list is empty", async () => {
    const store = openComputerStore(":memory:");
    const handle = createComputersHandler({
      store,
      secret: SECRET,
      now: () => NOW,
    });
    await handle(
      request("POST", "account-1", "computer", {
        name: "Mac do Fulano",
        publicKeyJwk: KEY,
      }),
    );
    const removed = await handle(removing("account-1", "computer", "mac-1"));
    expect(removed?.status).toBe(204);
    const listed = await handle(request("GET", "account-1", "phone"));
    expect((await listed?.json()) as { computers: unknown[] }).toEqual({
      computers: [],
    });
    // Removing a row that is no longer there is a 404, not a 500.
    expect(
      (await handle(removing("account-1", "computer", "mac-1")))?.status,
    ).toBe(404);
    store.close();
  });

  test("a phone or another account cannot remove the computer", async () => {
    const store = openComputerStore(":memory:");
    const handle = createComputersHandler({
      store,
      secret: SECRET,
      now: () => NOW,
    });
    await handle(
      request("POST", "account-1", "computer", {
        name: "Mac do Fulano",
        publicKeyJwk: KEY,
      }),
    );
    expect(
      (await handle(removing("account-1", "phone", "mac-1")))?.status,
    ).toBe(403);
    // Another account's token for the same id finds nothing in its own list: 404, not a leak.
    expect(
      (await handle(removing("account-2", "computer", "mac-1")))?.status,
    ).toBe(404);
    expect(store.list("account-1")).toHaveLength(1);
    store.close();
  });
});
