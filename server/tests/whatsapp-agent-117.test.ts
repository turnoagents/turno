import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { createDeliveryAccountService } from "../src/delivery/accounts";
import { decideByReply } from "../src/delivery/approval-reply";
import { createInboundHandler } from "../src/delivery/inbound";
import { createDeliveryRoutes } from "../src/delivery/routes";
import { createDeliveryRunners } from "../src/delivery/runners";
import type { DeliveryStore } from "../src/delivery/store";
import {
  type DeliveryAccount,
  type DeliveryBinding,
  type DeliveryContact,
  DeliveryProviderError,
} from "../src/delivery/types";
import { createWhatsAppAgentTransport } from "../src/delivery/whatsapp-agent";

const TEST_ENC = randomBytes(32).toString("base64");
const GOOD_KEY = "test-whatsapp-agent-valid-001";
const ROTATED_KEY = "test-whatsapp-agent-rotated-002";
const BAD_KEY = "test-whatsapp-agent-invalid-000";

type StoredCredential = {
  id: string;
  encryptedValue: string;
  revokedAt: Date | null;
};

function makeInMemoryEnv() {
  const accounts = new Map<string, DeliveryAccount>();
  const bindings = new Map<string, DeliveryBinding>();
  const contacts = new Map<string, DeliveryContact>();
  const credentials = new Map<string, StoredCredential>();

  const store = {
    async createAccount(input: {
      ownerUserId: string;
      ownerType: "person" | "company";
      agentId: string | null;
      transport: DeliveryAccount["transport"];
      mode: "personal" | "company";
      externalId: string;
      label: string;
      config?: Record<string, unknown>;
      status?: DeliveryAccount["status"];
    }): Promise<DeliveryAccount> {
      const now = new Date();
      const row: DeliveryAccount = {
        id: randomUUID(),
        ownerUserId: input.ownerUserId,
        ownerType: input.ownerType,
        agentId: input.agentId,
        transport: input.transport,
        mode: input.mode,
        externalId: input.externalId,
        label: input.label,
        credentialId: null,
        config: input.config ?? {},
        status: input.status ?? "connected",
        lastErrorCode: null,
        lastErrorAt: null,
        createdAt: now,
        updatedAt: now,
      };
      accounts.set(row.id, row);
      return { ...row, config: { ...row.config } };
    },
    async account(id: string): Promise<DeliveryAccount | null> {
      const row = accounts.get(id);
      return row ? { ...row, config: { ...row.config } } : null;
    },
    async accountsFor(ownerUserId: string): Promise<DeliveryAccount[]> {
      return [...accounts.values()]
        .filter((a) => a.ownerUserId === ownerUserId)
        .map((a) => ({ ...a, config: { ...a.config } }));
    },
    async activeAccounts(
      transport?: DeliveryAccount["transport"],
    ): Promise<DeliveryAccount[]> {
      return [...accounts.values()]
        .filter(
          (a) =>
            a.status !== "disabled" &&
            (!transport || a.transport === transport),
        )
        .map((a) => ({ ...a, config: { ...a.config } }));
    },
    async updateAccount(
      id: string,
      patch: {
        credentialId?: string | null;
        config?: Record<string, unknown>;
        label?: string;
        agentId?: string | null;
      },
    ): Promise<DeliveryAccount | null> {
      const row = accounts.get(id);
      if (!row) return null;
      const updated: DeliveryAccount = {
        ...row,
        ...(patch.credentialId !== undefined
          ? { credentialId: patch.credentialId }
          : {}),
        ...(patch.config !== undefined ? { config: { ...patch.config } } : {}),
        ...(patch.label !== undefined ? { label: patch.label } : {}),
        ...(patch.agentId !== undefined ? { agentId: patch.agentId } : {}),
        updatedAt: new Date(),
      };
      accounts.set(id, updated);
      return { ...updated, config: { ...updated.config } };
    },
    async setAccountStatus(
      id: string,
      status: DeliveryAccount["status"],
      errorCode: string | null,
    ): Promise<void> {
      const row = accounts.get(id);
      if (!row) return;
      accounts.set(id, {
        ...row,
        status,
        lastErrorCode: errorCode,
        lastErrorAt: errorCode ? new Date() : null,
        updatedAt: new Date(),
      });
    },
    async disableBindingsForAccount(accountId: string): Promise<void> {
      for (const [id, binding] of bindings) {
        if (binding.accountId === accountId) {
          bindings.set(id, { ...binding, enabled: false });
        }
      }
    },
    async findBinding(
      transport: DeliveryBinding["transport"],
      realm: string,
      identity: string,
    ): Promise<DeliveryBinding | null> {
      return (
        [...bindings.values()].find(
          (b) =>
            b.enabled &&
            b.transport === transport &&
            b.realm === realm &&
            b.identity === identity,
        ) ?? null
      );
    },
    async bind(input: {
      ownerUserId: string;
      channelId: string;
      agentId: string;
      threadId: string;
      transport: DeliveryBinding["transport"];
      identity: string;
      realm: string;
      address: string;
      accountId?: string | null;
      audience?: "owner" | "external";
    }): Promise<DeliveryBinding> {
      const row: DeliveryBinding = {
        id: randomUUID(),
        ownerUserId: input.ownerUserId,
        channelId: input.channelId,
        agentId: input.agentId,
        threadId: input.threadId,
        transport: input.transport,
        identity: input.identity,
        realm: input.realm,
        address: input.address,
        accountId: input.accountId ?? null,
        audience: input.audience ?? "owner",
        enabled: true,
        optedOutAt: null,
        createdAt: new Date(),
      };
      bindings.set(row.id, row);
      return row;
    },
    async upsertContactInbound(input: {
      accountId: string;
      ownerUserId: string;
      address: string;
      displayName: string | null;
      verified: boolean;
    }): Promise<DeliveryContact> {
      const key = `${input.accountId}:${input.address}`;
      const existing = contacts.get(key);
      const row: DeliveryContact = existing ?? {
        id: randomUUID(),
        accountId: input.accountId,
        ownerUserId: input.ownerUserId,
        address: input.address,
        displayName: input.displayName,
        verified: input.verified,
        optedOutAt: null,
        lastInboundAt: new Date(),
        lastOutboundAt: null,
        lastTextHash: null,
        lastTextAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      contacts.set(key, row);
      return row;
    },
    async setContactOptOut() {},
    async contact(accountId: string, address: string) {
      return contacts.get(`${accountId}:${address}`) ?? null;
    },
    async readChallenge() {
      return null;
    },
    async consumeChallenge() {
      return false;
    },
    async listBindings(ownerUserId: string) {
      return [...bindings.values()].filter(
        (b) => b.ownerUserId === ownerUserId,
      );
    },
    async devices() {
      return [];
    },
    async history() {
      return [];
    },
  };

  const credentialStore = {
    async create(input: { encryptedValue: string }) {
      const id = randomUUID();
      credentials.set(id, {
        id,
        encryptedValue: input.encryptedValue,
        revokedAt: null,
      });
      return { id };
    },
    async readSecret(id: string) {
      return credentials.get(id) ?? null;
    },
    async revoke(id: string) {
      const row = credentials.get(id);
      if (row) row.revokedAt = new Date();
    },
  };

  return {
    accounts,
    bindings,
    contacts,
    credentials,
    store: store as unknown as DeliveryStore,
    credentialStore,
  };
}

type FakeMetaEvent = {
  offset: number;
  message: Record<string, unknown>;
  contactName?: string;
};

function createFakeMetaServer(options?: {
  validKeys?: Set<string>;
  agentId?: string;
  mediaHost?: string;
}) {
  const validKeys = options?.validKeys ?? new Set([GOOD_KEY]);
  const agentId = options?.agentId ?? "100000000000001";
  const mediaHost = options?.mediaHost ?? "media.whatsapp.net";
  const events: FakeMetaEvent[] = [];
  let headOffset = 0;
  let nextPollOverride: (() => Response) | null = null;
  const sentMessages: Array<Record<string, unknown>> = [];
  const sentStatuses: Array<Record<string, unknown>> = [];
  const uploadedMedia = new Map<
    string,
    { bytes: Uint8Array; mimeType: string }
  >();
  const mediaUrls = new Map<
    string,
    { url: string; bytes: Uint8Array; mimeType: string }
  >();

  function pushBacklog(
    message: Record<string, unknown>,
    contactName = "Owner",
  ) {
    headOffset += 1;
    events.push({ offset: headOffset, message, contactName });
  }

  function pushIncoming(
    message: Record<string, unknown>,
    contactName = "Owner",
  ) {
    headOffset += 1;
    events.push({ offset: headOffset, message, contactName });
    return headOffset;
  }

  function registerInboundMedia(
    mediaId: string,
    bytes: Uint8Array,
    mimeType: string,
    overrideUrl?: string,
  ) {
    mediaUrls.set(mediaId, {
      url:
        overrideUrl ??
        `https://${mediaHost}/whatsapp_business/attachments/?mid=${mediaId}`,
      bytes,
      mimeType,
    });
  }

  const fakeFetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const urlStr = typeof input === "string" ? input : input.toString();
    const url = new URL(urlStr);
    const headers = new Headers(init?.headers);
    const auth = headers.get("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";

    if (!validKeys.has(token)) {
      return Response.json(
        { error: { message: "Invalid access token.", code: 190 } },
        { status: 401 },
      );
    }

    for (const [mediaId, entry] of mediaUrls) {
      if (urlStr === entry.url) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const chunkSize = Math.max(
              1,
              Math.floor(entry.bytes.byteLength / 4),
            );
            for (let i = 0; i < entry.bytes.byteLength; i += chunkSize) {
              controller.enqueue(entry.bytes.slice(i, i + chunkSize));
            }
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": entry.mimeType },
        });
      }
      if (
        url.pathname === `/agent/v1/media/${mediaId}` &&
        init?.method === "GET"
      ) {
        return Response.json({
          id: mediaId,
          url: entry.url,
          mime_type: entry.mimeType,
          sha256: "abc123",
          file_size: entry.bytes.byteLength,
        });
      }
    }

    if (url.pathname === "/agent/v1/updates" && init?.method === "GET") {
      if (nextPollOverride) {
        const fn = nextPollOverride;
        nextPollOverride = null;
        return fn();
      }
      const rawOffset = url.searchParams.get("offset");
      if (rawOffset === null) {
        if (headOffset === 0) return new Response(null, { status: 204 });
        return Response.json({
          object: "whatsapp_agent",
          next_offset: headOffset + 1,
          entry: [{ id: agentId, changes: [] }],
        });
      }
      const fromOffset = Number(rawOffset);
      const pending = events.filter((e) => e.offset >= fromOffset);
      if (pending.length === 0) return new Response(null, { status: 204 });
      const maxOffset = Math.max(...pending.map((e) => e.offset));
      return Response.json({
        object: "whatsapp_agent",
        next_offset: maxOffset + 1,
        entry: [
          {
            id: agentId,
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  contacts: pending.map((p) => ({
                    wa_id: p.message.from,
                    profile: { name: p.contactName ?? "Owner" },
                  })),
                  messages: pending.map((p) => p.message),
                },
              },
            ],
          },
        ],
      });
    }

    if (url.pathname === "/agent/v1/messages" && init?.method === "POST") {
      const body = JSON.parse(String(init.body ?? "{}")) as Record<
        string,
        unknown
      >;
      sentMessages.push(body);
      return Response.json({
        messaging_product: "whatsapp",
        messages: [{ id: `wamid.out.${sentMessages.length}` }],
      });
    }

    if (url.pathname === "/agent/v1/statuses" && init?.method === "POST") {
      const body = JSON.parse(String(init.body ?? "{}")) as Record<
        string,
        unknown
      >;
      sentStatuses.push(body);
      return Response.json({ success: true });
    }

    if (url.pathname === "/agent/v1/media" && init?.method === "POST") {
      const form = init.body as FormData;
      const file = form.get("file") as Blob;
      const mimeType = String(form.get("type") ?? "application/octet-stream");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const id = `media_${uploadedMedia.size + 1}`;
      uploadedMedia.set(id, { bytes, mimeType });
      return Response.json({ id });
    }

    return Response.json(
      { error: { message: "Not found", code: 100 } },
      { status: 404 },
    );
  }) as unknown as typeof fetch;

  return {
    fakeFetch,
    validKeys,
    sentMessages,
    sentStatuses,
    uploadedMedia,
    pushBacklog,
    pushIncoming,
    registerInboundMedia,
    setNextPollOverride(fn: () => Response) {
      nextPollOverride = fn;
    },
  };
}

describe("WhatsApp Agent Platform v1 (Task 117)", () => {
  test("connects with valid key, rejects invalid key before saving, and enforces 5-account limit", async () => {
    const env = makeInMemoryEnv();
    const meta = createFakeMetaServer();
    const accounts = createDeliveryAccountService({
      store: env.store,
      credentials: env.credentialStore as never,
      encryptionKey: TEST_ENC,
      sessionRoot: "./wa-agent-test",
      publicUrl: "",
      bridge: { stop() {} } as never,
      node: "node",
      bridgeScript: "",
      whatsappAgentFetch: meta.fakeFetch,
    });

    const scope = {
      ownerUserId: "user-1",
      channelId: "ch-1",
      agentId: "bot-1",
      threadId: "th-1",
    };

    await expect(
      accounts.connectWhatsAppAgent({ scope, apiKey: BAD_KEY }),
    ).rejects.toMatchObject({
      provider: "WhatsAppAgent",
      code: "token_invalid",
    });
    expect(env.accounts.size).toBe(0);
    expect(env.credentials.size).toBe(0);

    for (let i = 1; i <= 5; i += 1) {
      const { account } = await accounts.connectWhatsAppAgent({
        scope: { ...scope, agentId: `bot-${i}`, channelId: `ch-${i}` },
        apiKey: GOOD_KEY,
        label: `Agente ${i}`,
      });
      expect(account.transport).toBe("whatsapp_agent");
      expect(account.status).toBe("connected");
      expect(account.credentialId).toBeTruthy();
    }

    await expect(
      accounts.connectWhatsAppAgent({
        scope: { ...scope, agentId: "bot-6", channelId: "ch-6" },
        apiKey: GOOD_KEY,
      }),
    ).rejects.toMatchObject({ code: "whatsapp_agent_limit_reached" });
  });

  test("skips backlog on first connect, receives new messages with read+typing, and resumes offset after restart", async () => {
    const env = makeInMemoryEnv();
    const meta = createFakeMetaServer();
    meta.pushBacklog({
      id: "wamid.old.1",
      from: "user:creator_42",
      timestamp: "1700000000",
      type: "text",
      text: { body: "Mensagem antiga do backlog" },
    });

    const accounts = createDeliveryAccountService({
      store: env.store,
      credentials: env.credentialStore as never,
      encryptionKey: TEST_ENC,
      sessionRoot: "./wa-agent-test",
      publicUrl: "",
      bridge: { stop() {} } as never,
      node: "node",
      bridgeScript: "",
      whatsappAgentFetch: meta.fakeFetch,
    });

    const { account } = await accounts.connectWhatsAppAgent({
      scope: {
        ownerUserId: "user-1",
        channelId: "ch-1",
        agentId: "bot-1",
        threadId: "th-1",
      },
      apiKey: GOOD_KEY,
    });

    const received: Array<{
      text: string;
      externalId: string;
      source: string;
    }> = [];
    const inbound = createInboundHandler({
      store: env.store,
      accounts,
      receive: async (msg) => {
        received.push({
          text: msg.text,
          externalId: msg.externalId,
          source: msg.source,
        });
      },
    });

    const runner1 = createDeliveryRunners({
      store: env.store,
      accounts,
      inbound,
      whatsappAgentTimeoutSeconds: 0,
    });

    const sweep1 = await runner1.sweepWhatsAppAgent();
    expect(sweep1.handled).toBe(0);
    expect(received.length).toBe(0);

    meta.pushIncoming({
      id: "wamid.new.1",
      from: "user:creator_42",
      timestamp: "1700000100",
      type: "text",
      text: { body: "Olá agente!" },
    });

    const sweep2 = await runner1.sweepWhatsAppAgent();
    expect(sweep2.handled).toBe(1);
    expect(received).toEqual([
      {
        text: "Olá agente!",
        externalId: "wamid.new.1",
        source: "whatsapp_agent",
      },
    ]);
    expect(meta.sentStatuses).toEqual([
      {
        messaging_product: "whatsapp",
        status: "read",
        message_id: "wamid.new.1",
        typing_indicator: { type: "text" },
      },
    ]);

    const storedAccount = await env.store.account(account.id);
    expect(typeof storedAccount?.config.nextOffset).toBe("number");

    const runner2 = createDeliveryRunners({
      store: env.store,
      accounts,
      inbound,
      whatsappAgentTimeoutSeconds: 0,
    });
    const sweepAfterRestart = await runner2.sweepWhatsAppAgent();
    expect(sweepAfterRestart.handled).toBe(0);
    expect(received.length).toBe(1);
  });

  test("splits outbound messages > 4,096 chars, uploads/sends image, and downloads inbound audio", async () => {
    const env = makeInMemoryEnv();
    const meta = createFakeMetaServer();
    const transport = createWhatsAppAgentTransport({
      apiKey: GOOD_KEY,
      fetch: meta.fakeFetch,
    });

    const longText = "a".repeat(9_000);
    const sendRes = await transport.send({
      id: "out-1",
      address: "user:creator_42",
      text: longText,
    });
    expect(sendRes.status).toBe("sent");
    expect(meta.sentMessages.length).toBe(3);
    const lengths = meta.sentMessages.map(
      (m) => (m.text as { body: string }).body.length,
    );
    expect(lengths).toEqual([4_096, 4_096, 9_000 - 4_096 * 2]);

    const imgBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    const uploaded = await transport.uploadMedia({
      bytes: imgBytes,
      mimeType: "image/png",
      kind: "image",
      filename: "chart.png",
    });
    expect(uploaded.id).toBe("media_1");
    await transport.sendMedia({
      to: "user:creator_42",
      type: "image",
      mediaId: uploaded.id,
      caption: "c".repeat(1_500),
    });
    const imgMsg = meta.sentMessages[3] as {
      type: string;
      image: { id: string; caption: string };
    };
    expect(imgMsg.type).toBe("image");
    expect(imgMsg.image.id).toBe("media_1");
    expect(imgMsg.image.caption.length).toBe(1_024);

    const audioBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3, 4]);
    meta.registerInboundMedia("audio_media_99", audioBytes, "audio/ogg");
    const accounts = createDeliveryAccountService({
      store: env.store,
      credentials: env.credentialStore as never,
      encryptionKey: TEST_ENC,
      sessionRoot: "./wa-agent-test",
      publicUrl: "",
      bridge: { stop() {} } as never,
      node: "node",
      bridgeScript: "",
      whatsappAgentFetch: meta.fakeFetch,
    });
    const { account } = await accounts.connectWhatsAppAgent({
      scope: {
        ownerUserId: "user-1",
        channelId: "ch-1",
        agentId: "bot-1",
        threadId: "th-1",
      },
      apiKey: GOOD_KEY,
    });

    let downloadedSize = 0;
    const receivedTexts: string[] = [];
    const inbound = createInboundHandler({
      store: env.store,
      accounts,
      receive: async (msg) => {
        receivedTexts.push(msg.text);
      },
    });
    await inbound.whatsappAgentMessage(
      account,
      {
        id: "wamid.aud.1",
        from: "user:creator_42",
        timestamp: "1700000200",
        type: "audio",
        text: "",
        displayName: "Owner",
        contextMessageId: null,
        contextFrom: null,
        media: {
          kind: "audio",
          id: "audio_media_99",
          mimeType: "audio/ogg",
          sha256: "abc123",
          caption: null,
          filename: null,
          voice: true,
        },
      },
      transport,
      {
        onMediaDownloaded: ({ downloaded }) => {
          downloadedSize = downloaded.sizeBytes;
        },
      },
    );
    expect(downloadedSize).toBe(audioBytes.byteLength);
    expect(receivedTexts[0]).toContain("[audio recebido]");
  });

  test("handles revoked key -> action_required, key rotation on same account, 409/429 backoff, and disconnect", async () => {
    const env = makeInMemoryEnv();
    const meta = createFakeMetaServer();
    const accounts = createDeliveryAccountService({
      store: env.store,
      credentials: env.credentialStore as never,
      encryptionKey: TEST_ENC,
      sessionRoot: "./wa-agent-test",
      publicUrl: "",
      bridge: { stop() {} } as never,
      node: "node",
      bridgeScript: "",
      whatsappAgentFetch: meta.fakeFetch,
    });

    const { account } = await accounts.connectWhatsAppAgent({
      scope: {
        ownerUserId: "user-1",
        channelId: "ch-1",
        agentId: "bot-1",
        threadId: "th-1",
      },
      apiKey: GOOD_KEY,
    });
    const originalCredId = account.credentialId as string;

    let fakeNow = 1_000_000;
    const inbound = createInboundHandler({
      store: env.store,
      accounts,
      receive: async () => {},
    });
    const runner = createDeliveryRunners({
      store: env.store,
      accounts,
      inbound,
      whatsappAgentTimeoutSeconds: 0,
      whatsappAgentConflictBackoffMs: 60_000,
      whatsappAgentRateLimitBackoffMs: 60_000,
      now: () => fakeNow,
    });

    meta.setNextPollOverride(() =>
      Response.json(
        { error: { message: "Conflict", code: 1752041 } },
        { status: 409 },
      ),
    );
    await runner.sweepWhatsAppAgent();
    let acc = await env.store.account(account.id);
    expect(acc?.status).toBe("connected");
    expect(acc?.lastErrorCode).toBeNull();

    fakeNow += 61_000;
    meta.setNextPollOverride(() =>
      Response.json(
        { error: { message: "Conflict", code: 1752041 } },
        { status: 409 },
      ),
    );
    await runner.sweepWhatsAppAgent();
    acc = await env.store.account(account.id);
    expect(acc?.status).toBe("connected");
    expect(acc?.lastErrorCode).toBe("whatsapp_agent_in_use_elsewhere");

    fakeNow += 61_000;
    meta.setNextPollOverride(() =>
      Response.json(
        { error: { message: "Rate limit", code: 130429 } },
        { status: 429 },
      ),
    );
    await runner.sweepWhatsAppAgent();
    acc = await env.store.account(account.id);
    expect(acc?.status).toBe("connected");

    fakeNow += 61_000;
    meta.validKeys.delete(GOOD_KEY);
    await runner.sweepWhatsAppAgent();
    acc = await env.store.account(account.id);
    expect(acc?.status).toBe("action_required");
    expect(acc?.lastErrorCode).toBe("whatsapp_agent_token_invalid");

    meta.validKeys.add(ROTATED_KEY);
    const rotated = await accounts.rotateWhatsAppAgentKey(
      account.id,
      ROTATED_KEY,
    );
    expect(rotated.id).toBe(account.id);
    expect(rotated.agentId).toBe("bot-1");
    expect(rotated.status).toBe("connected");
    expect(env.credentials.get(originalCredId)?.revokedAt).not.toBeNull();

    const rotatedCredId = rotated.credentialId as string;
    await accounts.disconnectWhatsAppAgent(account.id);
    const disconnected = await env.store.account(account.id);
    expect(disconnected?.status).toBe("disabled");
    expect(disconnected?.credentialId).toBeNull();
    expect(disconnected?.agentId).toBe("bot-1");
    expect(env.credentials.get(rotatedCredId)?.revokedAt).not.toBeNull();
  });

  test("refuses media download outside Meta allowlist and aborts streaming media above cap", async () => {
    const meta = createFakeMetaServer();
    meta.registerInboundMedia(
      "other_host_media",
      new Uint8Array([1, 2, 3]),
      "image/png",
      "https://blocked.invalid/file.png",
    );
    meta.registerInboundMedia(
      "huge_sticker",
      new Uint8Array(600 * 1024),
      "image/webp",
    );

    const transport = createWhatsAppAgentTransport({
      apiKey: GOOD_KEY,
      fetch: meta.fakeFetch,
    });

    await expect(
      transport.downloadMedia({ mediaId: "other_host_media", kind: "image" }),
    ).rejects.toBeInstanceOf(DeliveryProviderError);
    await expect(
      transport.downloadMedia({ mediaId: "other_host_media", kind: "image" }),
    ).rejects.toMatchObject({ code: "media_host_not_allowed" });

    await expect(
      transport.downloadMedia({ mediaId: "huge_sticker", kind: "sticker" }),
    ).rejects.toMatchObject({ code: "media_too_large" });
  });

  test("HTTP routes never leak apiKey or user:<id> and approval reply 1/2 works on whatsapp_agent", async () => {
    const env = makeInMemoryEnv();
    const meta = createFakeMetaServer();
    const accounts = createDeliveryAccountService({
      store: env.store,
      credentials: env.credentialStore as never,
      encryptionKey: TEST_ENC,
      sessionRoot: "./wa-agent-test",
      publicUrl: "",
      bridge: { stop() {} } as never,
      node: "node",
      bridgeScript: "",
      whatsappAgentFetch: meta.fakeFetch,
    });

    const routes = createDeliveryRoutes({
      store: env.store,
      router: { receiveNative: async () => ({ queued: true }) },
      requireUser: async (c, next) => {
        c.set("actor", { id: "user-1", role: "user" } as never);
        await next();
      },
      scopeFor: async (owner, channelId, agentId) => ({
        ownerUserId: owner,
        channelId,
        agentId,
        threadId: "th-1",
      }),
      listConversations: async () => ({ channels: [], nextCursor: null }),
      history: async () => [],
      accounts,
      available: { whatsappAgent: true },
    });

    const res = await routes.request("/whatsapp-agent/connect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        channelId: "ch-1",
        agentId: "bot-1",
        apiKey: GOOD_KEY,
      }),
    });
    expect(res.status).toBe(201);
    const bodyText = await res.text();
    expect(bodyText).not.toContain(GOOD_KEY);
    expect(bodyText).not.toContain("user:");

    const listRes = await routes.request("/whatsapp-agent/accounts");
    expect(listRes.status).toBe(200);
    const listText = await listRes.text();
    expect(listText).not.toContain(GOOD_KEY);
    expect(listText).not.toContain("user:");

    const binding = await env.store.bind({
      ownerUserId: "user-1",
      channelId: "ch-1",
      agentId: "bot-1",
      threadId: "th-1",
      transport: "whatsapp_agent",
      identity: "user:creator_42",
      realm: "100000000000001",
      address: "user:creator_42",
      audience: "owner",
    });

    let decidedWith: string | null = null;
    const replies: string[] = [];
    const approvalResult = await decideByReply(
      {
        store: { openApprovals: async () => ["apr-1"] },
        approvals: {
          store: {
            get: async () =>
              ({
                id: "apr-1",
                status: "pending",
                action: {
                  botId: "bot-1",
                  threadId: "th-1",
                  toolRef: "shell",
                  scope: "run",
                },
              }) as never,
          },
          decide: async (_owner, _id, decision) => {
            decidedWith = decision;
            return { id: "apr-1", status: "approved" } as never;
          },
        },
        botName: async () => "Assistente",
        offerReply: async ({ text }) => {
          replies.push(text);
        },
        decider: async () => ({ id: "user-1", role: "admin" }),
        locale: "pt-BR",
      },
      { binding, text: "1", externalId: "wamid.reply.1" },
    );
    expect(approvalResult.handled).toBe(true);
    expect(decidedWith).toBe("allow_once");
    expect(replies.length).toBe(1);
  });
});
