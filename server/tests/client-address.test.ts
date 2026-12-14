import { describe, expect, test } from "bun:test";
import {
  clientAddressForLimits,
  parseTrustedProxyCidrs,
  siteOriginsFromEnvironment,
} from "../src/client-address";

const proxy = parseTrustedProxyCidrs("172.18.0.0/16, fd00::/8");

describe("trusted proxy client address", () => {
  test("without configuration the socket is the caller and a header is ignored", () => {
    const none = parseTrustedProxyCidrs("");
    expect(
      clientAddressForLimits({
        socketAddress: "203.0.113.5",
        forwardedFor: "198.51.100.9",
        trustedProxies: none,
      }),
    ).toBe("203.0.113.5");
  });

  test("behind a trusted proxy the last untrusted address is the caller", () => {
    expect(
      clientAddressForLimits({
        socketAddress: "172.18.0.3",
        forwardedFor: "198.51.100.9, 172.18.0.4",
        trustedProxies: proxy,
      }),
    ).toBe("198.51.100.9");
  });

  test("a forged prefix cannot win: the chain is read from the right", () => {
    expect(
      clientAddressForLimits({
        socketAddress: "172.18.0.3",
        forwardedFor: "1.1.1.1, 198.51.100.9, 172.18.0.4",
        trustedProxies: proxy,
      }),
    ).toBe("198.51.100.9");
  });

  test("a direct caller cannot spoof the header", () => {
    expect(
      clientAddressForLimits({
        socketAddress: "198.51.100.20",
        forwardedFor: "1.1.1.1",
        trustedProxies: proxy,
      }),
    ).toBe("198.51.100.20");
  });

  test("ports, brackets, IPv6, malformed entries and a long list", () => {
    expect(
      clientAddressForLimits({
        socketAddress: "172.18.0.3",
        forwardedFor: "198.51.100.9:4312, 172.18.0.4",
        trustedProxies: proxy,
      }),
    ).toBe("198.51.100.9");
    expect(
      clientAddressForLimits({
        socketAddress: "172.18.0.3",
        forwardedFor: "[2001:db8::7]:443, fd00::9",
        trustedProxies: proxy,
      }),
    ).toBe("2001:db8::7");
    expect(
      clientAddressForLimits({
        socketAddress: "172.18.0.3",
        forwardedFor: "not-an-address, 172.18.0.4",
        trustedProxies: proxy,
      }),
    ).toBe("172.18.0.3");
    const long = Array.from(
      { length: 40 },
      (_, index) => `198.51.100.${index}`,
    );
    expect(
      clientAddressForLimits({
        socketAddress: "172.18.0.3",
        forwardedFor: long.join(", "),
        trustedProxies: proxy,
      }),
    ).toBe("198.51.100.39");
  });

  test("invalid CIDR configuration fails at startup", () => {
    expect(() => parseTrustedProxyCidrs("172.18.0.0/99")).toThrow(
      "TRUSTED_PROXY_CIDRS",
    );
    expect(() => parseTrustedProxyCidrs("not-a-network")).toThrow(
      "TRUSTED_PROXY_CIDRS",
    );
  });
});

describe("site origins", () => {
  test("apex and www are separate exact origins", () => {
    expect(
      siteOriginsFromEnvironment({
        SITE_ORIGINS: "https://turnoagents.com, https://www.turnoagents.com",
      } as NodeJS.ProcessEnv),
    ).toEqual(["https://turnoagents.com", "https://www.turnoagents.com"]);
  });

  test("SITE_ORIGIN keeps working, and a path is refused", () => {
    expect(
      siteOriginsFromEnvironment({
        SITE_ORIGIN: "https://turnoagents.com",
      } as NodeJS.ProcessEnv),
    ).toEqual(["https://turnoagents.com"]);
    expect(() =>
      siteOriginsFromEnvironment({
        SITE_ORIGIN: "https://turnoagents.com/form",
      } as NodeJS.ProcessEnv),
    ).toThrow("SITE_ORIGINS");
  });
});
