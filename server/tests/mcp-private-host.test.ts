import { describe, expect, test } from "bun:test";
import { listTools } from "../src/plugins/mcp";

/**
 * #405, S-05 — the connection itself is what refuses a name that resolves inside.
 *
 * The URL floor refuses what LOOKS internal. `169.254.169.254.nip.io` and `localtest.me` look
 * ordinary and resolve to the metadata service and to loopback. This asks the real `listTools`, so
 * what is pinned is the door every MCP call goes through — not just the predicate it calls.
 *
 * A refusal happens BEFORE any request: the address is resolved and judged first, so nothing here
 * needs a listener, and a regression that moved the check after the fetch would show up as a hang or
 * a network error instead of these sentences.
 */

describe("the MCP client and a host that resolves inside", () => {
  test("localtest.me is refused before anything is dialled", async () => {
    const refusal = await listTools({ url: "https://localtest.me/mcp" }).catch(
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(Error);
    expect(String((refusal as Error).message)).toMatch(
      /own network|public|resolves/i,
    );
  });

  test("a nip.io name pointing at the metadata service is refused", async () => {
    const refusal = await listTools({
      url: "https://169.254.169.254.nip.io/mcp",
    }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(Error);
    expect(String((refusal as Error).message)).toMatch(
      /own network|public|resolves/i,
    );
  });

  test("the deployment's own exception is what lets a private server through", async () => {
    // With `allowPrivateHosts`, the address check steps aside: what happens next is the connection,
    // and a made-up local name fails there instead of at the refusal. The assertion is only that
    // the refusal sentence is NOT the one from the address check.
    const outcome = await listTools({
      url: "https://mcp.casa.local/mcp",
      allowPrivateHosts: true,
    }).catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(Error);
    expect(String((outcome as Error).message)).not.toMatch(/own network/i);
  }, 30_000);
});
