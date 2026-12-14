import { expect, test } from "bun:test";
import { memoryTrustStore, trustComputer } from "@/lib/remote/trust";

/**
 * Trust on first use, for the computer's key.
 *
 * The code and the four words are gone (CEO, 27/11), so this is what answers "is this really my
 * computer": the key the account published, remembered the first time and compared afterwards. A
 * changed key is refused before a socket opens — the central can add a computer to the list, it
 * cannot make the phone accept a key it never saw.
 */

const COMPUTER = {
  computerId: "mac-1",
  name: "Estúdio",
  publicKey: "spki-AAAA",
};

test("the first contact pins the key", async () => {
  const store = memoryTrustStore();
  const verdict = await trustComputer(store, COMPUTER, 1_000);
  expect(verdict.ok).toBe(true);
  if (verdict.ok) {
    expect(verdict.firstUse).toBe(true);
    expect(verdict.trusted.publicKey).toBe("spki-AAAA");
    expect(verdict.trusted.firstSeen).toBe(1_000);
  }
  expect((await store.read("mac-1"))?.publicKey).toBe("spki-AAAA");
});

test("the same key afterwards is the same computer, and not a first use", async () => {
  const store = memoryTrustStore();
  await trustComputer(store, COMPUTER, 1_000);
  const again = await trustComputer(store, COMPUTER, 2_000);
  expect(again.ok).toBe(true);
  if (again.ok) {
    expect(again.firstUse).toBe(false);
    // The first sighting is kept: a reinstall does not silently move the date.
    expect(again.trusted.firstSeen).toBe(1_000);
  }
});

test("a different key is refused, and the phone says which one it knew", async () => {
  const store = memoryTrustStore();
  await trustComputer(store, COMPUTER, 1_000);
  const changed = await trustComputer(
    store,
    { ...COMPUTER, publicKey: "spki-BBBB" },
    2_000,
  );
  expect(changed.ok).toBe(false);
  if (!changed.ok) {
    expect(changed.reason).toBe("identity-changed");
    expect(changed.known?.publicKey).toBe("spki-AAAA");
  }
  // Refusing does not overwrite what was known: the person decides, not the next answer.
  expect((await store.read("mac-1"))?.publicKey).toBe("spki-AAAA");
});

test("two computers are two keys, and forgetting one does not touch the other", async () => {
  const store = memoryTrustStore();
  await trustComputer(store, COMPUTER, 1_000);
  await trustComputer(
    store,
    { computerId: "mac-2", publicKey: "spki-CCCC" },
    1_000,
  );
  expect((await store.read("mac-2"))?.publicKey).toBe("spki-CCCC");
  await store.forget("mac-1");
  expect(await store.read("mac-1")).toBeUndefined();
  expect((await store.read("mac-2"))?.publicKey).toBe("spki-CCCC");
});

test("a computer that reappears after being forgotten is a first use again", async () => {
  const store = memoryTrustStore();
  await trustComputer(store, COMPUTER, 1_000);
  await store.forget("mac-1");
  const again = await trustComputer(store, COMPUTER, 3_000);
  expect(again.ok).toBe(true);
  if (again.ok) expect(again.firstUse).toBe(true);
});
