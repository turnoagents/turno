import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

const GUARD_PATH = resolve(import.meta.dir, "../scripts/test-network-guard.ts");

function runWithDeniedListen(code: "EPERM" | "EACCES") {
  const script = `
    const err = Object.assign(new Error("Failed to listen at 127.0.0.1"), {
      code: ${JSON.stringify(code)},
      syscall: "listen",
    });
    Bun.listen = () => { throw err; };
    delete process.env.HTTP_PROXY;
    delete process.env.HTTPS_PROXY;
    delete process.env.http_proxy;
    delete process.env.https_proxy;
    await import(${JSON.stringify(GUARD_PATH)});
    const http = await import("node:http");
    const https = await import("node:https");
    let fetchErr = "";
    try {
      await fetch("https://example.com/blocked");
    } catch (e) {
      fetchErr = e instanceof Error ? e.message : String(e);
    }
    let httpErr = "";
    try {
      http.default.request("http://example.com/blocked");
    } catch (e) {
      httpErr = e instanceof Error ? e.message : String(e);
    }
    let httpsErr = "";
    try {
      https.default.get("https://example.com/blocked");
    } catch (e) {
      httpsErr = e instanceof Error ? e.message : String(e);
    }
    console.log(JSON.stringify({
      fetchErr,
      httpErr,
      httpsErr,
      refusals: globalThis.openbotTestNetworkRefusals ?? [],
      httpProxy: process.env.HTTP_PROXY ?? null,
      httpsProxy: process.env.HTTPS_PROXY ?? null,
    }));
  `;

  const proc = Bun.spawnSync([process.execPath, "-e", script], {
    env: {
      ...process.env,
      OPENBOT_LIVE_COMPOSIO: "",
      OPENBOT_LIVE_ARCADE: "",
      OPENBOT_LIVE_SCREEN: "",
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

describe("test-network-guard degrades gracefully when Bun.listen is denied", () => {
  test.each(["EPERM", "EACCES"] as const)(
    "continues without local proxy on %s and still refuses fetch and node:http(s)",
    (code) => {
      const result = runWithDeniedListen(code);
      expect(result.exitCode).toBe(0);
      expect(result.stderr.trim()).toBe(
        "network guard: sem proxy local (EPERM)",
      );

      const payload = JSON.parse(result.stdout.trim()) as {
        fetchErr: string;
        httpErr: string;
        httpsErr: string;
        refusals: string[];
        httpProxy: string | null;
        httpsProxy: string | null;
      };
      expect(payload.fetchErr).toContain("Tests do not use the network");
      expect(payload.httpErr).toContain("Tests do not use the network");
      expect(payload.httpsErr).toContain("Tests do not use the network");
      expect(payload.refusals).toEqual([
        "https://example.com/blocked",
        "example.com",
        "example.com",
      ]);
      expect(payload.httpProxy).toBeNull();
      expect(payload.httpsProxy).toBeNull();
    },
  );
});
