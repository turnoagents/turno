import { describe, expect, test } from "bun:test";
import {
  clientToken,
  clientTokens,
  clientVersionRefusal,
  compareVersions,
  isVersion,
  parseClientHeader,
  parseMinimumClients,
} from "./client-version";

describe("the client header", () => {
  test("names the apps and the versions as written", () => {
    expect(parseClientHeader("web/1.2.0 desktop/1.10.0-rc.1")).toEqual([
      { kind: "web", version: "1.2.0" },
      { kind: "desktop", version: "1.10.0-rc.1" },
    ]);
    expect(clientToken("web", "1.0.1")).toBe("web/1.0.1");
  });

  test("ignores a program that is not one of our apps", () => {
    expect(clientTokens("curl/8.7.1 web/1.0.0")).toEqual([
      { kind: "web", written: "1.0.0" },
    ]);
    expect(parseClientHeader("curl/8.7.1")).toEqual([]);
    expect(parseClientHeader(undefined)).toEqual([]);
  });

  test("reads at most eight tokens and keeps the version raw for the caller", () => {
    const tokens = parseClientHeader(
      Array.from({ length: 10 }, (_, index) => `web/1.0.${index}`).join(" "),
    );
    expect(tokens).toHaveLength(8);
    expect(tokens.map((token) => token.version)).toEqual([
      "1.0.0",
      "1.0.1",
      "1.0.2",
      "1.0.3",
      "1.0.4",
      "1.0.5",
      "1.0.6",
      "1.0.7",
    ]);
    expect(clientTokens("web/not-a-release")).toEqual([
      { kind: "web", written: "not-a-release" },
    ]);
    expect(parseClientHeader("web/not-a-release")).toEqual([]);
  });
});

describe("release order", () => {
  test("numbers first, then a pre-release before its release", () => {
    expect(compareVersions("1.2.0", "1.10.0")).toBe(-1);
    expect(compareVersions("1.10.0", "1.2.0")).toBe(1);
    expect(compareVersions("1.2.0", "1.2.0")).toBe(0);
    expect(compareVersions("v1.2.0", "1.2.0")).toBe(0);
    expect(compareVersions("1.2.0-rc.1", "1.2.0")).toBe(-1);
    expect(compareVersions("1.2.0-rc.2", "1.2.0-rc.1")).toBe(1);
    expect(compareVersions("1.2.0-rc.10", "1.2.0-rc.2")).toBe(1);
    expect(compareVersions("1.2.0-alpha", "1.2.0-alpha.1")).toBe(-1);
    expect(compareVersions("banana", "1.2.0")).toBeUndefined();
  });

  test("a version is three numbers with an optional pre-release", () => {
    for (const value of ["1.2.0", "v1.2.0", "1.2.0-rc.1", "10.20.30-beta.2"])
      expect(isVersion(value)).toBe(true);
    for (const value of ["1.2", "1", "1.2.3.4", "v", "", null, 1])
      expect(isVersion(value)).toBe(false);
  });
});

describe("the minimum an operator configured", () => {
  test("reads the pairs and leaves out what it cannot know", () => {
    expect(parseMinimumClients("web=1.2.0, desktop=1.3.0")).toEqual({
      web: "1.2.0",
      desktop: "1.3.0",
    });
    expect(parseMinimumClients("web = 1.2.0 desktop = v1.3.0")).toEqual({
      web: "1.2.0",
      desktop: "v1.3.0",
    });
    expect(parseMinimumClients("tabela=1.0.0 web=banana web=1.0.0")).toEqual({
      web: "1.0.0",
    });
    expect(parseMinimumClients(undefined)).toEqual({});
  });

  test("refuses only an app below its minimum", () => {
    const minimums = { web: "1.2.0", desktop: "2.0.0" };
    expect(clientVersionRefusal("web/1.1.9", minimums)).toEqual({
      kind: "web",
      version: "1.1.9",
      minimumVersion: "1.2.0",
    });
    expect(clientVersionRefusal("web/1.2.0", minimums)).toBeNull();
    expect(clientVersionRefusal("web/1.3.0", minimums)).toBeNull();
    expect(clientVersionRefusal("mobile/1.0.0", minimums)).toBeNull();
    expect(clientVersionRefusal(null, minimums)).toBeNull();
    expect(clientVersionRefusal("web/1.0.0", {})).toBeNull();
  });

  test("an app older than one minimum is refused even beside a newer one", () => {
    expect(
      clientVersionRefusal("web/2.0.0 desktop/1.9.0", {
        web: "1.2.0",
        desktop: "2.0.0",
      }),
    ).toEqual({
      kind: "desktop",
      version: "1.9.0",
      minimumVersion: "2.0.0",
    });
  });
});
