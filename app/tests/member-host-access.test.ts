import { expect, test } from "bun:test";
import {
  memberBaseUrl,
  memberDesktopId,
  memberRenewalDelay,
} from "@/lib/desktop/member-host-access";

test("the member worker uses the active server origin, never a fixed loopback", () => {
  expect(memberBaseUrl("https://team.example")).toBe("https://team.example");
  expect(memberBaseUrl("http://192.168.0.20:3611/")).toBe(
    "http://192.168.0.20:3611",
  );
  for (const invalid of [
    "https://team.example/api",
    "https://team.example/?x=1",
    "ftp://team.example",
    "not a url",
  ])
    expect(memberBaseUrl(invalid), invalid).toBeNull();
});

test("the token is renewed five minutes before the server's hour, with a floor", () => {
  const now = 1_000_000;
  expect(memberRenewalDelay(now + 60 * 60_000, now)).toBe(55 * 60_000);
  // A clock that already looks expired does not spin: one short retry.
  expect(memberRenewalDelay(now - 1, now)).toBe(60_000);
});

test("the desktop id is stable per server, without the token", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } as never;
  const first = memberDesktopId("https://team.example", storage);
  expect(memberDesktopId("https://team.example", storage)).toBe(first);
  const other = memberDesktopId("https://other.example", storage);
  expect(other).not.toBe(first);
  expect(first).not.toContain("token");
});
