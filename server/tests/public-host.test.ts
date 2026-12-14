import { describe, expect, test } from "bun:test";
import {
  isPublicAddress,
  privateHostRefusal,
  resolvePublicHost,
} from "../src/network/public-host";

/**
 * #405, S-05 — a public NAME that resolves to a private ADDRESS.
 *
 * The text filter already refuses `localhost`, address literals and `.internal` names. What it cannot
 * see is that `169.254.169.254.nip.io` and `localtest.me` are ordinary public names that resolve to
 * the cloud metadata service and to loopback. These tests give the resolver an answer and check what
 * the deployment does with it, so nothing here touches a real network.
 */

/** A resolver that answers with the addresses given, as `dns.lookup({all:true})` does. */
const resolving =
  (...addresses: string[]) =>
  async () =>
    addresses.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));

const failing = async () => {
  throw new Error("ENOTFOUND");
};

describe("the address judgement", () => {
  test("public addresses pass", () => {
    for (const address of ["93.184.216.34", "1.1.1.1", "2606:4700:4700::1111"])
      expect(isPublicAddress(address)).toBe(true);
  });

  test("the ranges that matter are refused", () => {
    for (const address of [
      "127.0.0.1",
      "127.1.2.3",
      "10.0.0.5",
      "172.16.4.4",
      "192.168.1.1",
      "169.254.169.254", // the metadata service
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "fe80::1%en0",
      "2001:db8::1",
    ])
      expect(isPublicAddress(address)).toBe(false);
  });

  test("something that is not an address is not public", () => {
    expect(isPublicAddress("not-an-address")).toBe(false);
    expect(isPublicAddress("")).toBe(false);
  });
});

describe("resolving a host", () => {
  test("nip.io and localtest.me are refused, on the answer, not the text", async () => {
    // Exactly what these names do in the real world.
    const metadata = await resolvePublicHost("169.254.169.254.nip.io", {
      resolve: resolving("169.254.169.254"),
    });
    expect(metadata.ok).toBe(false);
    if (!metadata.ok) expect(metadata.reason).toMatch(/own network|public/i);

    const loopback = await resolvePublicHost("localtest.me", {
      resolve: resolving("127.0.0.1"),
    });
    expect(loopback.ok).toBe(false);
  });

  test("a public host is accepted", async () => {
    const resolved = await resolvePublicHost("mcp.example.com", {
      resolve: resolving("93.184.216.34"),
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) expect(resolved.addresses).toHaveLength(1);
  });

  test("one private answer among public ones is enough to refuse", async () => {
    // A resolver's order must not decide whether the request reaches the metadata service.
    const mixed = await resolvePublicHost("split.example.com", {
      resolve: resolving("93.184.216.34", "169.254.169.254"),
    });
    expect(mixed.ok).toBe(false);
  });

  test("a name that does not resolve is refused", async () => {
    expect(
      (await resolvePublicHost("nx.example.com", { resolve: failing })).ok,
    ).toBe(false);
  });

  test("an address literal is judged without asking the resolver", async () => {
    let asked = 0;
    const counted = async () => {
      asked += 1;
      return [];
    };
    await resolvePublicHost("127.0.0.1", { resolve: counted });
    expect(asked).toBe(0);
  });
});

describe("the refusal a stored URL meets", () => {
  const url = (raw: string) => new URL(raw);

  test("a private-resolution host is refused, with a sentence", async () => {
    const refusal = await privateHostRefusal(url("https://localtest.me/mcp"), {
      resolve: resolving("127.0.0.1"),
    });
    expect(refusal).not.toBeNull();
    expect(refusal).toMatch(/public|own network/i);
  });

  test("the deployment's own exception lets it through", async () => {
    const refusal = await privateHostRefusal(
      url("https://mcp.casa.local/mcp"),
      {
        allowPrivateHosts: true,
        resolve: resolving("192.168.0.9"),
      },
    );
    expect(refusal).toBeNull();
  });

  test("a public host has no refusal", async () => {
    expect(
      await privateHostRefusal(url("https://mcp.example.com/mcp"), {
        resolve: resolving("93.184.216.34"),
      }),
    ).toBeNull();
  });
});

/**
 * #405, S-05 (review) — prefixes that are not a whole number of hexadecimal digits.
 *
 * The previous comparison rounded the prefix up to whole nibbles, so a /3 compared one digit and a
 * /23 compared six. Both are bit boundaries, not digit boundaries, and each table row is one of the
 * two failures: `3xxx::` is global but was refused, and `2001:1xx::` is reserved but escaped.
 */
describe("IPv6 prefixes at the bit boundary", () => {
  test("global addresses that the rounded comparison used to refuse", () => {
    // The old /3 compared one nibble against `2000::`, so every `3xxx::` looked like it began at 2.
    expect(isPublicAddress("3000::1")).toBe(true);
    expect(isPublicAddress("3fff::1")).toBe(false); // reserved by 3fff::/20, and that is a separate rule
    expect(isPublicAddress("2a00:1450:4001:80f::200e")).toBe(true); // one real resolver answer
    expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
  });

  test("reserved addresses that the rounded comparison used to let through", () => {
    // 2001::/23 is reserved; a /23 ends mid-nibble, at 2001:01ff.
    expect(isPublicAddress("2001:100::1")).toBe(false);
    expect(isPublicAddress("2001:1ff::1")).toBe(false);
    // …and the next /23 is global, which is what makes the boundary the thing to test.
    expect(isPublicAddress("2001:200::1")).toBe(true);
    expect(isPublicAddress("2001:db8::1")).toBe(false); // documentation, a /32
    expect(isPublicAddress("2001:db9::1")).toBe(true);
    expect(isPublicAddress("3fff::1")).toBe(false); // 3fff::/20 is reserved
    // 3fff::/20 ends inside the SECOND group: the whole first group is 3fff in the block.
    expect(isPublicAddress("3fff:fff::1")).toBe(false);
    expect(isPublicAddress("3fff:1000::1")).toBe(true);
    expect(isPublicAddress("3ff0::1")).toBe(true); // a different first group entirely
    expect(isPublicAddress("2002:a00:1::1")).toBe(false); // 6to4 of 10.0.0.1
    expect(isPublicAddress("2003::1")).toBe(true);
  });

  test("an IPv4 address wearing IPv6 spelling is judged as that IPv4 address", () => {
    // Dual-stack and NAT64 both put a reachable IPv4 address in the low 32 bits.
    expect(isPublicAddress("::ffff:127.0.0.1")).toBe(false);
    expect(isPublicAddress("::ffff:169.254.169.254")).toBe(false);
    expect(isPublicAddress("::ffff:10.0.0.1")).toBe(false);
    expect(isPublicAddress("64:ff9b::127.0.0.1")).toBe(false);
    expect(isPublicAddress("64:ff9b::169.254.169.254")).toBe(false);
    expect(isPublicAddress("::ffff:93.184.216.34")).toBe(true);
    // `::` and `::1` keep their own judgement rather than becoming 0.0.0.0 and 0.0.0.1.
    expect(isPublicAddress("::1")).toBe(false);
    expect(isPublicAddress("::")).toBe(false);
  });

  test("a prefix of zero or 128 behaves", () => {
    // Not in the lists, but the arithmetic has to be right at both ends.
    expect(isPublicAddress("::2")).toBe(false); // outside 2000::/3
    expect(isPublicAddress("fe80::1")).toBe(false);
    expect(isPublicAddress("ff02::1")).toBe(false);
  });
});
