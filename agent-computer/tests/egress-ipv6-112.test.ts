import { afterEach, describe, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { Socket } from "node:net";

mock.module("../../shared/openbot-browser", () => ({
  isPersonBrowserId: (id: string) => id.startsWith("person-"),
}));

const { connectInTurn, filterConnectableAddresses, setEgressResolver, tunnel } =
  await import("../src/egress");

afterEach(() => {
  setEgressResolver(null);
});

function createFakeSocket(behavior: "connect" | "fail" | "drop_proxy"): Socket {
  const emitter = new EventEmitter() as Socket & {
    destroyed?: boolean;
    written?: string[];
  };
  emitter.destroyed = false;
  emitter.written = [];
  emitter.destroy = (() => {
    emitter.destroyed = true;
    return emitter;
  }) as Socket["destroy"];
  emitter.write = ((chunk: string | Buffer) => {
    emitter.written!.push(String(chunk));
    if (behavior === "drop_proxy") {
      queueMicrotask(() => emitter.emit("close"));
    }
    return true;
  }) as Socket["write"];
  emitter.unshift = (() => {}) as Socket["unshift"];

  queueMicrotask(() => {
    if (behavior === "fail") {
      emitter.emit("error", new Error("ENETUNREACH"));
    } else {
      emitter.emit("connect");
    }
  });
  return emitter;
}

describe("#112 Egress multi-address DNS fallback and proxy fail-closed", () => {
  test("1) A + AAAA without IPv6 route falls back and connects via IPv4", async () => {
    const tried: string[] = [];
    const dial = ({ host }: { host: string; port: number }) => {
      tried.push(host);
      // IPv6 unreachable, IPv4 succeeds.
      return createFakeSocket(host.includes(":") ? "fail" : "connect");
    };

    const ok = await new Promise<boolean>((resolve) => {
      connectInTurn(
        {
          host: "dual.example.test",
          port: 443,
          addresses: ["2001:db8::1", "198.51.100.10"],
        },
        () => resolve(true),
        () => resolve(false),
        500,
        dial,
      );
    });
    expect(ok).toBe(true);
    expect(tried).toEqual(["198.51.100.10"]);
  });

  test("2) IPv4 blocked/unreachable and IPv6 ok falls back and connects via IPv6", async () => {
    const tried: string[] = [];
    const dial = ({ host }: { host: string; port: number }) => {
      tried.push(host);
      // IPv4 fails, IPv6 succeeds.
      return createFakeSocket(host.includes(":") ? "connect" : "fail");
    };

    const ok = await new Promise<boolean>((resolve) => {
      connectInTurn(
        {
          host: "v6only.example.test",
          port: 443,
          addresses: ["198.51.100.20", "2001:db8::2"],
        },
        () => resolve(true),
        () => resolve(false),
        500,
        dial,
      );
    });
    expect(ok).toBe(true);
    expect(tried).toEqual(["198.51.100.20", "2001:db8::2"]);
  });

  test("3) Forbidden cloud metadata / link-local address in the middle of DNS list is skipped", async () => {
    const filtered = filterConnectableAddresses([
      "198.51.100.1",
      "169.254.169.254",
      "fe80::1",
      "2001:db8::3",
    ]);
    expect(filtered).toEqual(["198.51.100.1", "2001:db8::3"]);

    const tried: string[] = [];
    const dial = ({ host }: { host: string; port: number }) => {
      tried.push(host);
      return createFakeSocket(host === "2001:db8::3" ? "connect" : "fail");
    };

    const ok = await new Promise<boolean>((resolve) => {
      connectInTurn(
        {
          host: "mixed.example.test",
          port: 443,
          addresses: [
            "198.51.100.1",
            "169.254.169.254",
            "fe80::1",
            "2001:db8::3",
          ],
        },
        () => resolve(true),
        () => resolve(false),
        500,
        dial,
      );
    });
    expect(ok).toBe(true);
    expect(tried).toEqual(["198.51.100.1", "2001:db8::3"]);
    expect(tried).not.toContain("169.254.169.254");
    expect(tried).not.toContain("fe80::1");
  });

  test("4) Upstream proxy drops mid-tunnel or fails across all addresses -> errors without leaking direct", async () => {
    setEgressResolver(async (host) => {
      if (host === "proxy.example.test") {
        return ["2001:db8::99", "198.51.100.99"];
      }
      return ["203.0.113.50"];
    });

    const dialed: string[] = [];
    const dial = ({ host }: { host: string; port: number }) => {
      dialed.push(host);
      // Proxy IPv4 accepts TCP then drops mid-tunnel; target IP must NEVER be dialed directly.
      return createFakeSocket(host === "198.51.100.99" ? "drop_proxy" : "fail");
    };

    const err = await new Promise<Error | null>((resolve) => {
      tunnel(
        { host: "target.example.test", port: 443, addresses: ["203.0.113.50"] },
        { server: "http://proxy.example.test:8080" },
        () => resolve(null),
        (error) => resolve(error),
        dial,
      );
    });
    expect(err).not.toBeNull();
    expect(dialed).toEqual(["198.51.100.99"]);
    expect(dialed).not.toContain("203.0.113.50");
  });
});

describe("#112 always-denied addresses in IPv6 and mapped forms", () => {
  test("IPv4-mapped metadata, NAT64 metadata and IPv6 link-local are filtered before any dial", async () => {
    expect(
      filterConnectableAddresses([
        "::ffff:169.254.169.254",
        "64:ff9b::169.254.169.254",
        "fd00:ec2::254",
        "fe80::1",
        "2001:db8::4",
      ]),
    ).toEqual(["2001:db8::4"]);

    const tried: string[] = [];
    const failed = await new Promise<Error | null>((resolve) => {
      connectInTurn(
        { host: "169.254.169.254", port: 80 },
        () => resolve(null),
        (error) => resolve(error),
        500,
        ({ host }) => {
          tried.push(host);
          return createFakeSocket("connect");
        },
      );
    });
    expect(failed?.message).toContain("blocked");
    expect(tried).toEqual([]);
  });

  test("loopback and unique-local IPv6 are not metadata: they are only refused when the policy refuses", () => {
    /*
     * `::1` and `fd00::/8` are the person's own machine and private network, not a cloud metadata
     * endpoint. The computer's loopback services are excluded from the proxy in NO_PROXY, and a
     * private IPv6 network is a deployment choice; `ALWAYS_DENIED` must not block them silently.
     */
    expect(filterConnectableAddresses(["::1", "fd00::1"])).toEqual([
      "::1",
      "fd00::1",
    ]);
  });

  test("an upstream proxy that cannot resolve errors without ever dialing the target", async () => {
    setEgressResolver(async (host) => {
      if (host === "proxy.example.test") throw new Error("DNS down");
      return ["203.0.113.77"];
    });
    const dialed: string[] = [];
    const error = await new Promise<Error | null>((resolve) => {
      tunnel(
        { host: "target.example.test", port: 443, addresses: ["203.0.113.77"] },
        { server: "http://proxy.example.test:8080" },
        () => resolve(null),
        (failure) => resolve(failure),
        ({ host }) => {
          dialed.push(host);
          return createFakeSocket("connect");
        },
      );
    });
    expect(error).not.toBeNull();
    expect(dialed).toEqual([]);
  });
});
