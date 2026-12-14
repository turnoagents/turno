import { describe, expect, it } from "bun:test";
import { normaliseAddress, ServerAddressError } from "../src/servers/address";

const refused = [
  "https://169.254.169.254",
  "https://169.254.170.2",
  "https://169.254.1.1",
  "https://2852039166",
  "https://0xA9FEA9FE",
  "https://metadata.google.internal",
  "https://metadata.goog",
  "https://METADATA.GOOGLE.INTERNAL",
  "https://metadata.google.internal.",
  "https://100.100.100.200",
  "https://[fd00:ec2::254]",
  "https://[::ffff:169.254.169.254]",
  "https://[fe80::1]",
];

const accepted = [
  "https://vps.example.com",
  "https://10.0.0.5",
  "https://172.16.0.5",
  "https://192.168.1.10",
  "https://100.64.0.1",
  "https://[fd00::1]",
  "https://turno.tailnet.ts.net",
  "http://localhost:3001",
  "http://127.0.0.1:3001",
];

describe("Sentinel attack on the #404 address policy", () => {
  it("refuses metadata and link-local in every spelling", () => {
    for (const address of refused) {
      expect(() => normaliseAddress(address), address).toThrow(
        ServerAddressError,
      );
    }
  });

  it("accepts Tailscale, LAN, ULA, public VPS and loopback", () => {
    for (const address of accepted) {
      expect(normaliseAddress(address), address).toBe(address);
    }
  });

  it("shows the remaining gap: a custom name resolving to metadata is accepted", () => {
    // The server does not fetch, but the app connects; the known metadata names are refused,
    // a custom DNS name that resolves to 169.254.169.254 is not resolved here.
    expect(normaliseAddress("https://evil.example.com")).toBe(
      "https://evil.example.com",
    );
  });
});
