import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * #436 — the front door no longer closes a slow route at 10 s.
 *
 * Measured in production: the quota read took 12.3 s, Bun closed the connection at 10.6 s, Caddy
 * logged a 502 with "EOF", and the server finished successfully into a socket nobody was reading.
 * The read path is answered from a cache now, but the front door must not turn any slow route into a
 * 502 again.
 *
 * This reads the source rather than starting a server: what has to be true is structural — the
 * option is set on the one `serve` call, and the per-request timeouts that need longer are still
 * there. A test that started Bun would prove the number only for the Bun of the day.
 */

const SOURCE = join(import.meta.dir, "..", "src", "http-server.ts");

describe("the front door", () => {
  test("sets an explicit idle timeout above Bun's 10 s default", async () => {
    const source = await readFile(SOURCE, "utf8");
    const match = /idleTimeout:\s*(\d+)/.exec(source);
    expect(match).not.toBeNull();
    const seconds = Number(match?.[1]);
    // Above the 10 s that produced the 502, and not so high that a dead socket lingers.
    expect(seconds).toBeGreaterThan(10);
    expect(seconds).toBeLessThanOrEqual(60);
  });

  test("keeps the per-request timeouts that must outlast it", async () => {
    const source = await readFile(SOURCE, "utf8");
    /*
     * These are the routes that were already deliberately longer than the old default: a dictation
     * upload, a parked MCP approval, a run that has not sent its first event, a browser waiting on
     * the person's machine. If the default changes and one of them is dropped, the route silently
     * gets the new default instead of its own budget.
     */
    for (const marker of [
      "DICTATION_HTTP_IDLE_SECONDS",
      "server.timeout(request, 70)",
      "server.timeout(request, 300)",
      "browserRequestSeconds",
    ])
      expect(source).toContain(marker);
  });

  test("websockets are untouched: the timeout is on the HTTP request, not the socket", async () => {
    const source = await readFile(SOURCE, "utf8");
    /*
     * `idleTimeout` applies to idle HTTP requests. An upgraded connection is not one, and the
     * websocket upgrade path returns before any `server.timeout` call. This pins that the upgrade
     * branches still exist above the timeout calls, so a refactor cannot start timing sockets out.
     */
    const upgrade = source.indexOf("isWebSocketUpgrade");
    expect(upgrade).toBeGreaterThan(-1);
    expect(source.indexOf("server.timeout(request, 70)")).toBeGreaterThan(
      upgrade,
    );
  });
});
