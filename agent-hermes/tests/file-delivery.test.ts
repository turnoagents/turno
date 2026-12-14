import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createHermesFileDelivery,
  isInsideRoot,
  isRefusedBridgePath,
} from "../src/file-delivery";

/*
 * The bridge half of F1's path rule, on its own.
 *
 * WHY THIS FILE EXISTS SEPARATELY FROM THE INTEGRATION TEST. There, the server also checks every
 * path, so every refusal looked correct even with the bridge's check removed — the two layers mask
 * each other's absence. These tests drive the client with a `fetch` that records whether a request
 * went out: if the bridge refuses, nothing is sent, and that is the only thing that proves the
 * bridge is doing its own job rather than relying on the server.
 */

/*
 * A REAL DIRECTORY, because these tests are about what happens before a file is read. A made-up path
 * is refused by `realpath` before the rule under test ever runs, which is how the first version of
 * this file passed for the wrong reason.
 */
let root = "";
let work = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "f1-client-"));
  work = join(root, "work");
  await mkdir(work, { recursive: true });
  await writeFile(join(work, "report.pdf"), "%PDF-1.4 ok");
  await writeFile(join(work, ".env"), "SECRET=1");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A client whose transport records every request that reaches it. */
function spyClient() {
  const sent: string[] = [];
  const client = createHermesFileDelivery(
    { url: "http://bridge.test/files", token: "t" },
    (async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      sent.push(String(headers["x-openbot-path"]));
      return new Response(JSON.stringify({ id: "f", name: "n", size: 1 }), {
        status: 201,
      });
    }) as unknown as typeof fetch,
  );
  return { client, sent };
}

describe("the bridge's own path rule", () => {
  test("a file outside every root never reaches the transport", async () => {
    const { client, sent } = spyClient();
    const result = await client.deliver({
      run: "r",
      threadId: "t",
      roots: [work],
      path: "/etc/passwd",
    });
    expect(result.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  test("a secret inside the root never reaches the transport", async () => {
    const { client, sent } = spyClient();
    const result = await client.deliver({
      run: "r",
      threadId: "t",
      roots: [root],
      path: join(work, ".env"),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/may not share/);
    expect(sent).toHaveLength(0);
  });

  test("/proc/self/environ never reaches the transport", async () => {
    const { client, sent } = spyClient();
    const result = await client.deliver({
      run: "r",
      threadId: "t",
      roots: ["/proc"],
      path: "/proc/self/environ",
    });
    expect(result.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  test("no roots at all refuses, and says why", async () => {
    const { client, sent } = spyClient();
    const result = await client.deliver({
      run: "r",
      threadId: "t",
      roots: [],
      path: join(work, "report.pdf"),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("no folder");
    expect(sent).toHaveLength(0);
  });

  test("a relative path is refused without touching the disk", async () => {
    const { client, sent } = spyClient();
    const result = await client.deliver({
      run: "r",
      threadId: "t",
      roots: [root],
      path: "report.pdf",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("not absolute");
    expect(sent).toHaveLength(0);
  });
});

describe("the two name rules", () => {
  test("every secret name is refused", () => {
    for (const name of [
      ".env",
      ".env.local",
      ".netrc",
      "auth.json",
      "credentials.json",
      "config.yaml",
      "profile.yaml",
      "id_rsa",
      "server.pem",
      "private.key",
      "cert.p12",
    ])
      expect(isRefusedBridgePath(`${root}/work/${name}`)).toBe(true);
  });

  test("an ordinary output name is not", () => {
    for (const name of ["report.pdf", "chart.png", "notes.md", "data.csv"])
      expect(isRefusedBridgePath(`${root}/work/${name}`)).toBe(false);
  });

  test("the system folders are refused by where they are", () => {
    for (const path of ["/proc/self/environ", "/sys/kernel/x", "/etc/shadow"])
      expect(isRefusedBridgePath(path)).toBe(true);
    // A directory merely starting with the same letters is not one of them.
    expect(isRefusedBridgePath("/etcetera/report.pdf")).toBe(false);
  });

  test("inside is compared by path segment, not by string prefix", () => {
    expect(isInsideRoot("/work/agent", "/work/agent-evil/x")).toBe(false);
    expect(isInsideRoot("/work/agent", "/work/agent/x")).toBe(true);
    expect(isInsideRoot("/work/agent", "/work/agent")).toBe(false);
  });
});
