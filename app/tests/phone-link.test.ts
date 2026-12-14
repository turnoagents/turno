import { describe, expect, test } from "bun:test";
import {
  connectLink,
  type PhoneConnection,
  serveCommand,
  stopCommand,
} from "@/lib/phone";

/*
 * THE CODE THE PHONE SCANS (`MOBILE-CONTROL` #124, `MOBILE-APP` #122). It carries the address and
 * nothing else: no token, no session, no password. Losing the QR costs nothing, and a code that named
 * a credential would be one to keep secret.
 */

const ready: PhoneConnection = {
  installed: true,
  address: "https://mac.tail.ts.net:8446",
  port: 3010,
  served: true,
  listenPort: 8444,
  state: "ready",
};

/** What the CEO's Mac really answers: another app holds 8443, so the suggestion starts at 8444. */
const needsServe: PhoneConnection = {
  installed: true,
  address: "https://mac.tail.ts.net",
  port: 3010,
  served: false,
  listenPort: 8444,
  state: "needs-serve",
};

describe("the QR the desktop shows", () => {
  test("carries Turno's scheme and the address, encoded", () => {
    expect(connectLink(ready)).toBe(
      "turno://connect?url=https%3A%2F%2Fmac.tail.ts.net%3A8446",
    );
  });

  test("there is no code before there is an address", () => {
    expect(connectLink({ address: null })).toBeNull();
    expect(connectLink({ address: null })).toBeNull();
  });

  test("the code grants nothing by itself: it holds no token and no session", () => {
    const link = connectLink(ready);
    expect(link).not.toContain("token");
    expect(link).not.toContain("password");
    expect(link).not.toContain("session");
    // Only the address parameter, so a code cannot smuggle a second instruction to the app.
    expect([...new URL(link ?? "").searchParams.keys()]).toEqual(["url"]);
  });
});

describe("the command the person runs", () => {
  test("publishes only this machine's Turno, over HTTPS, in the tailnet", () => {
    expect(serveCommand(3010, needsServe.listenPort)).toBe(
      "tailscale serve --bg --https=8444 http://127.0.0.1:3010",
    );
  });

  test("never suggests a port another app already serves", () => {
    // The CEO's Mac: 8443 serving http://127.0.0.1:4390. The command must not name it.
    expect(serveCommand(3010, needsServe.listenPort)).not.toContain("8443");
    expect(stopCommand(needsServe.listenPort)).not.toContain("8443");
  });

  test("the way to stop names the same port it started on", () => {
    expect(stopCommand(8446)).toBe("tailscale serve --https=8446 off");
  });

  test("it is never funnel, which would put Turno on the public internet", () => {
    expect(serveCommand(3010, 8444)).not.toContain("funnel");
    expect(stopCommand(8444)).not.toContain("funnel");
  });

  test("the way to stop is always shown beside the way to start", () => {
    expect(stopCommand(8444)).toBe("tailscale serve --https=8444 off");
  });
});
