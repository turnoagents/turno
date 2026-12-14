import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { MAX_SHARED_FILE_BYTES } from "@openbot/shared/delivered-file";
import { inArray } from "drizzle-orm";
import { Hono } from "hono";
import { mintRunAssertion } from "../src/agents/callback-token";
import { sharedFileRoots } from "../src/agents/hermes-profiles";
import { botSeat, type ComputerSeat } from "../src/computer/computer-key";
import {
  ActionRefusedError,
  createComputerGateway,
} from "../src/computer/gateway";
import { createDatabase } from "../src/db/client";
import {
  attachments,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema";
import { createAgentFileRoutes } from "../src/files/agent-routes";
import {
  computerPathFor,
  computerShareFor,
  type ShareComputer,
} from "../src/files/share-source";
import { shareFileTool } from "../src/files/tool";
import { testDatabaseUrlFrom } from "./support/database";

/*
 * #494: `share_file` reads the run's seat, through the computer, and nothing else.
 *
 * The computer corpus here is a stand-in: it has only its own files, by seat. The workspace's own
 * boundary (realpath, fd, size, FIFO) is tested in `agent-computer/tests/workspace-download.test.ts`;
 * this file tests the server's choice of source, the tool, and the bridge.
 */

const configured = process.env.TEST_DATABASE_URL?.trim();
const db = configured ? describe : describe.skip;
const suite = randomUUID().slice(0, 8);
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const TOKEN = "f494-share-token";

db("share_file reads the run's seat (#494)", () => {
  let database: ReturnType<typeof createDatabase>;
  let actorId = "";
  let channelId = "";
  let threadId = "";
  let home = "";
  let app: Hono;
  let bridgeComputer: ShareComputer | undefined;
  const botA = `f494-a-${suite}`;
  const botB = `f494-b-${suite}`;

  const fakeComputer = (
    seat: ComputerSeat,
    files: Record<string, string>,
    realPaths: Record<string, string | null> = {},
  ): ShareComputer => ({
    seat,
    workspace: "/workspace",
    async share(path) {
      const value = files[path];
      if (value === undefined) {
        const { SharedFileRefused } = await import("../src/files/path-safety");
        throw new SharedFileRefused(`There is no file at '${basename(path)}'.`);
      }
      return {
        name: basename(path),
        bytes: new TextEncoder().encode(value),
        workspacePath: path in realPaths ? (realPaths[path] ?? null) : path,
      };
    },
  });

  const seatA = botSeat(botA);
  const seatB = botSeat(botB);
  const computerA = () => fakeComputer(seatA, { "file.txt": "a\n" });
  const computerB = () => fakeComputer(seatB, { "secret.txt": "b\n" });

  beforeAll(async () => {
    // One connection: this file must not add a second pool to a suite already near the server limit.
    database = createDatabase(testDatabaseUrlFrom(process.env), { max: 1 });
    actorId = `f494-actor-${suite}`;
    await database
      .insert(users)
      .values({ id: actorId, email: `${actorId}@example.test` });
    channelId = `f494-channel-${suite}`;
    await database
      .insert(channels)
      .values({ id: channelId, name: "#494", description: "Seat." });
    await database
      .insert(channelMemberships)
      .values({ channelId, userId: actorId });
    threadId = `f494-thread-${suite}`;
    await database
      .insert(intelligenceChannelMappings)
      .values({ channelId, userId: actorId, threadId });

    home = await mkdtemp(join(tmpdir(), "f494-home-"));
    for (const bot of [botA, botB]) {
      const roots = sharedFileRoots({ home, botId: bot });
      await mkdir(roots[0], { recursive: true });
      await mkdir(roots[1], { recursive: true });
      await mkdir(roots[2], { recursive: true });
      await writeFile(join(roots[0], "own.txt"), `${bot}\n`);
      await writeFile(join(roots[1], "img.png"), "png\n");
      await writeFile(join(roots[2], "a.mp3"), "mp3\n");
    }

    app = new Hono();
    app.route(
      "/",
      createAgentFileRoutes({
        database,
        token: TOKEN,
        encryptionKey: KEY,
        rootsFor: () => [],
        computerFor: async () => bridgeComputer,
      }),
    );
  });

  afterAll(async () => {
    await database
      .delete(attachments)
      .where(inArray(attachments.channelId, [channelId]));
    await database
      .delete(intelligenceChannelMappings)
      .where(inArray(intelligenceChannelMappings.threadId, [threadId]));
    await database
      .delete(channelMemberships)
      .where(inArray(channelMemberships.channelId, [channelId]));
    await database.delete(channels).where(inArray(channels.id, [channelId]));
    await database.delete(users).where(inArray(users.id, [actorId]));
    await database.$client.close();
    await rm(home, { recursive: true, force: true });
  });

  const tool = (
    roots: string[],
    computer?: ShareComputer,
    agentId = botA,
    profileRoots?: string[],
  ) =>
    shareFileTool({
      resolve: async () => ({
        database,
        channelId,
        ownerUserId: actorId,
        agentId,
        roots,
        ...(profileRoots ? { profileRoots } : {}),
        ...(computer ? { computer } : {}),
      }),
    });

  const signed = (botId = botA) =>
    mintRunAssertion(
      { actorId, botId, threadId, runId: randomUUID(), depth: 0 },
      KEY,
    );

  const deliver = (path: string, bytes: Uint8Array, botId = botA) =>
    app.request("/", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/octet-stream",
        "x-openbot-run": signed(botId),
        "x-openbot-thread": threadId,
        "x-openbot-path": encodeURIComponent(path),
      },
      body: bytes,
    });

  test("the tool shares a relative computer file of its own seat", async () => {
    const answer = await tool([], computerA()).execute({ path: "file.txt" });
    expect(answer).toContain("Shared");
  });

  test("the tool shares a /workspace/... path of its own seat", async () => {
    const answer = await tool([], computerA()).execute({
      path: `/workspace/computers/${botA}/file.txt`,
    });
    expect(answer).toContain("Shared");
  });

  test("the tool refuses another seat's file", async () => {
    const answer = await tool([], computerA()).execute({
      path: `/workspace/computers/${botB}/secret.txt`,
    });
    expect(answer).toStartWith("Refused");
  });

  test("the bridge shares a computer file of the assertion's seat", async () => {
    bridgeComputer = computerA();
    const response = await deliver(
      "/workspace/file.txt",
      new TextEncoder().encode("a\n"),
    );
    expect(response.status).toBe(201);
  });

  test("the bridge refuses another seat's file", async () => {
    bridgeComputer = computerA();
    const response = await deliver(
      `/workspace/computers/${botB}/secret.txt`,
      new TextEncoder().encode("b\n"),
    );
    expect(response.status).toBe(403);
  });

  test("the bridge with no seat and no roots gets the actionable message", async () => {
    bridgeComputer = undefined;
    const response = await deliver(
      "/workspace/file.txt",
      new TextEncoder().encode("a\n"),
    );
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("no folder to share from");
    expect(body.error).not.toContain("compartilhar");
  });

  test("the bot's own profile work, image and audio still share", async () => {
    for (const [index, name] of [
      [0, "own.txt"],
      [1, "img.png"],
      [2, "a.mp3"],
    ] as const) {
      const roots = sharedFileRoots({ home, botId: botA });
      const answer = await tool(roots, undefined, botA, roots).execute({
        path: join(roots[index], name),
      });
      expect(answer).toContain("Shared");
    }
  });

  test("two bots on different seats do not read each other, and each reads its own", async () => {
    const a = await tool([], computerA(), botA).execute({ path: "file.txt" });
    const b = await tool([], computerB(), botB).execute({ path: "secret.txt" });
    expect(a).toContain("Shared");
    expect(b).toContain("Shared");
    const crossed = await tool([], computerA(), botA).execute({
      path: "secret.txt",
    });
    expect(crossed).toStartWith("Refused");
  });

  test("the computer source passes a missing file through in English", async () => {
    const source = computerShareFor(
      {
        shareFile: async () => {
          throw new Error("There is no file at 'old.txt'.");
        },
      },
      seatA,
      actorId,
      "/workspace",
    );
    await expect(
      source.share("old.txt", MAX_SHARED_FILE_BYTES),
    ).rejects.toThrow("There is no file at 'old.txt'.");
  });

  test("the computer path normalizer keeps the seat prefix and the relative path", () => {
    expect(
      computerPathFor(`/workspace/computers/${botA}/file.txt`, computerA()),
    ).toBe("file.txt");
    expect(computerPathFor("file.txt", computerA())).toBe("file.txt");
    expect(computerPathFor("/workspace/file.txt", computerA())).toBe(
      "file.txt",
    );
    expect(
      computerPathFor("/opt/data/profiles/bot/work/own.txt", computerA()),
    ).toBeNull();
  });

  test("the tool refuses every private name before the computer is asked", async () => {
    let calls = 0;
    const computer: ShareComputer = {
      seat: seatA,
      workspace: "/workspace",
      async share(path) {
        calls += 1;
        return {
          name: path,
          bytes: new TextEncoder().encode("secret"),
          workspacePath: path,
        };
      },
    };
    for (const path of [
      ".env",
      "server.env",
      "id_rsa",
      "private.pem",
      "auth.json",
      "install-token",
      ".openbot-profiles.json",
    ]) {
      const answer = await tool([], computer).execute({ path });
      expect(answer).toStartWith("Refused");
    }
    expect(calls).toBe(0);
  });

  test("the tool refuses a link whose real path is private", async () => {
    const answer = await tool(
      [],
      fakeComputer(
        seatA,
        { "foto.png": "MODEL_KEY=secret" },
        { "foto.png": ".env" },
      ),
    ).execute({ path: "foto.png" });
    expect(answer).toStartWith("Refused");
  });

  test("the tool refuses when the computer does not name the opened file", async () => {
    const answer = await tool(
      [],
      fakeComputer(seatA, { "foto.png": "public" }, { "foto.png": null }),
    ).execute({ path: "foto.png" });
    expect(answer).toStartWith("Refused");
  });

  test("the tool shares an innocent link that resolves to an innocent file", async () => {
    const answer = await tool(
      [],
      fakeComputer(
        seatA,
        { "foto.png": "public" },
        { "foto.png": "notes.txt" },
      ),
    ).execute({ path: "foto.png" });
    expect(answer).toContain("Shared");
  });

  test("the bridge refuses direct private names and a link to one", async () => {
    for (const path of [
      ".env",
      "server.env",
      "id_rsa",
      "private.pem",
      "auth.json",
      "install-token",
    ]) {
      bridgeComputer = fakeComputer(
        seatA,
        { [path]: "secret" },
        { [path]: path },
      );
      const response = await deliver(
        `/workspace/${path}`,
        new TextEncoder().encode("secret"),
      );
      expect(response.status).toBe(403);
    }
    bridgeComputer = fakeComputer(
      seatA,
      { "foto.png": "secret" },
      { "foto.png": ".env" },
    );
    const linked = await deliver(
      "/workspace/foto.png",
      new TextEncoder().encode("secret"),
    );
    expect(linked.status).toBe(403);
  });

  test("the bridge refuses an old computer that does not name the opened file", async () => {
    bridgeComputer = fakeComputer(
      seatA,
      { "foto.png": "public" },
      { "foto.png": null },
    );
    const response = await deliver(
      "/workspace/foto.png",
      new TextEncoder().encode("public"),
    );
    expect(response.status).toBe(403);
  });

  test("the bridge shares an innocent link that resolves to an innocent file", async () => {
    bridgeComputer = fakeComputer(
      seatA,
      { "foto.png": "public" },
      { "foto.png": "notes.txt" },
    );
    const response = await deliver(
      "/workspace/foto.png",
      new TextEncoder().encode("public"),
    );
    expect(response.status).toBe(201);
  });

  test("the computer source cancels the body when the real path is private", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("secret"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const source = computerShareFor(
      {
        shareFile: async () => ({
          body,
          bytes: 6,
          name: "foto.png",
          workspacePath: ".env",
        }),
      },
      seatA,
      actorId,
      "/workspace",
    );
    await expect(
      source.share("foto.png", MAX_SHARED_FILE_BYTES),
    ).rejects.toThrow("kept private");
    expect(cancelled).toBeTrue();
  });

  test("the computer source refuses an old computer with no real path", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    const source = computerShareFor(
      {
        shareFile: async () => ({
          body,
          bytes: 0,
          name: "foto.png",
          workspacePath: null,
        }),
      },
      seatA,
      actorId,
      "/workspace",
    );
    await expect(
      source.share("foto.png", MAX_SHARED_FILE_BYTES),
    ).rejects.toThrow("did not say which file");
    expect(cancelled).toBeTrue();
  });

  test("the gateway allows share_file by default and refuses an explicit download deny", async () => {
    const audit: unknown[] = [];
    let fetched = 0;
    const gateway = createComputerGateway({
      provider: {
        name: "test",
        isolation: "per-person",
        locate: async () => "http://computer:4100",
        status: async (seat) => ({ botId: seat.botId, state: "ready" }),
        list: async () => [],
        stop: async () => ({ wasRunning: true }),
        reset: async () => ({ cleared: true }),
      },
      auditStore: {
        insert: async (event) => {
          audit.push(event);
        },
      },
      policy: () => ({
        mode: "enforce",
        allow: ["true"],
        deny: ['intent == "download_file"'],
      }),
      fetchImpl: (async () => {
        fetched += 1;
        return new Response(new Uint8Array([1, 2, 3]), {
          headers: { "content-length": "3" },
        });
      }) as unknown as typeof fetch,
    });
    await expect(
      gateway.shareFile(
        seatA,
        { id: actorId },
        { path: "file.txt", maxBytes: MAX_SHARED_FILE_BYTES },
      ),
    ).rejects.toThrow(ActionRefusedError);
    expect(fetched).toBe(0);
    expect(audit.length).toBe(1);
  });

  test("the gateway allows share_file with no policy and refuses 50MB+1 before reading", async () => {
    let fetched = 0;
    let cancelled = false;
    const gateway = createComputerGateway({
      provider: {
        name: "test",
        isolation: "per-person",
        locate: async () => "http://computer:4100",
        status: async (seat) => ({ botId: seat.botId, state: "ready" }),
        list: async () => [],
        stop: async () => ({ wasRunning: true }),
        reset: async () => ({ cleared: true }),
      },
      auditStore: { insert: async () => undefined },
      policy: () => undefined,
      fetchImpl: (async () => {
        fetched += 1;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new Uint8Array([1]));
            controller.close();
          },
          cancel() {
            cancelled = true;
          },
        });
        return new Response(body, {
          headers: { "content-length": String(MAX_SHARED_FILE_BYTES + 1) },
        });
      }) as unknown as typeof fetch,
    });
    await expect(
      gateway.shareFile(
        seatA,
        { id: actorId },
        { path: "big.bin", maxBytes: MAX_SHARED_FILE_BYTES },
      ),
    ).rejects.toThrow(ActionRefusedError);
    expect(fetched).toBe(1);
    expect(cancelled).toBe(true);
  });
});
