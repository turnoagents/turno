/**
 * The Baileys sidecar. We do not use the Hermes gateway (the embedded Bot never goes through it);
 * we reuse only its bridge process, which owns the WhatsApp Web socket and nothing about the turn.
 *
 * ONE PROCESS PER ACCOUNT. The supervisor starts it on demand, waits for `/health`, keeps the last
 * QR it printed (the app renders it; it is never logged), and stops it when idle. Every HTTP call
 * carries the per-account bearer token; the bridge listens on loopback only.
 */
import { createServer } from "node:net";
import type { ProviderFetch, TextTransport } from "./types";
import { DeliveryProviderError } from "./types";

export const BRIDGE_TOKEN_HEADER = "authorization";

export type BridgeProcess = {
  port: number;
  kill: () => void;
  exited: Promise<number>;
};

export type BridgeQr = { value: string; expiresAt: Date };

export function handleBridgePairEvent(
  event: { event?: unknown; qr?: unknown; error?: unknown },
  callbacks: { onQr?: (qr: string) => void; onLoggedOut?: () => void },
) {
  if (event.event === "qr" && typeof event.qr === "string")
    callbacks.onQr?.(event.qr);
  if (event.event === "error" && event.error === "logged_out")
    callbacks.onLoggedOut?.();
}

export type BridgeMessage = {
  id: string;
  chatId: string;
  senderId: string;
  senderAltId: string | null;
  text: string;
  fromMe: boolean;
  isGroup: boolean;
  timestamp: number | null;
  pushName: string | null;
  media: boolean;
};

/** Pick a free loopback port. The bridge binds it immediately; the race is small and retried. */
export async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : null;
      server.close(() => {
        if (port) resolve(port);
        else reject(new Error("bridge_port_unavailable"));
      });
    });
  });
}

export function createBridgeClient(input: {
  baseUrl: string;
  token: string;
  fetch?: ProviderFetch;
}) {
  const wire = input.fetch ?? fetch;
  async function request(path: string, init?: RequestInit): Promise<Response> {
    return wire(`${input.baseUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${input.token}`,
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
  }
  return {
    async health() {
      const response = await request("/health");
      if (!response.ok) return null;
      try {
        return (await response.json()) as {
          status?: string;
          session?: string;
        };
      } catch {
        return null;
      }
    },
    async messages(): Promise<BridgeMessage[]> {
      const response = await request("/messages");
      if (!response.ok) return [];
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return [];
      }
      if (!Array.isArray(body)) return [];
      return body.flatMap((event): BridgeMessage[] => {
        if (!event || typeof event !== "object" || Array.isArray(event))
          return [];
        const raw = event as Record<string, unknown>;
        const message =
          raw.message &&
          typeof raw.message === "object" &&
          !Array.isArray(raw.message)
            ? (raw.message as Record<string, unknown>)
            : raw;
        const id =
          typeof message.id === "string"
            ? message.id
            : typeof raw.id === "string"
              ? raw.id
              : "";
        const chatId =
          typeof message.chatId === "string"
            ? message.chatId
            : typeof message.chat_id === "string"
              ? message.chat_id
              : "";
        const senderId =
          typeof message.senderId === "string"
            ? message.senderId
            : typeof message.sender === "string"
              ? message.sender
              : chatId;
        const text =
          typeof message.text === "string"
            ? message.text
            : typeof message.body === "string"
              ? message.body
              : "";
        if (!id || !chatId) return [];
        return [
          {
            id,
            chatId,
            senderId,
            senderAltId:
              typeof message.senderAltId === "string"
                ? message.senderAltId
                : null,
            text,
            fromMe: message.fromMe === true,
            isGroup: message.isGroup === true || chatId.endsWith("@g.us"),
            timestamp:
              typeof message.timestamp === "number"
                ? message.timestamp
                : typeof raw.timestamp === "number"
                  ? raw.timestamp
                  : null,
            pushName:
              typeof message.pushName === "string" ? message.pushName : null,
            media: message.media === true || message.hasMedia === true,
          },
        ];
      });
    },
    async send(chatId: string, text: string): Promise<string> {
      const response = await request("/send", {
        method: "POST",
        body: JSON.stringify({ chatId, message: text }),
      });
      if (!response.ok) throw new Error(`bridge_send_${response.status}`);
      const body = (await response.json()) as {
        messageId?: unknown;
        success?: unknown;
      };
      if (typeof body.messageId !== "string" || !body.messageId)
        throw new Error("bridge_missing_message_id");
      return body.messageId;
    },
    async checkNumber(address: string): Promise<boolean | null> {
      const response = await request(
        `/check-number?phone=${encodeURIComponent(address)}`,
      );
      if (response.status === 404) return null;
      if (!response.ok) return null;
      try {
        const body = (await response.json()) as {
          exists?: unknown;
          numberExists?: unknown;
          chatId?: unknown;
        };
        if (typeof body.exists === "boolean") return body.exists;
        if (typeof body.numberExists === "boolean") return body.numberExists;
        if (typeof body.chatId === "string" && body.chatId) return true;
        return null;
      } catch {
        return null;
      }
    },
  };
}

export type BridgeClient = ReturnType<typeof createBridgeClient>;

/** The bridge as a `TextTransport`, so the router treats it like any other account provider. */
export function createBridgeTextTransport(
  client: BridgeClient,
  options: { verifyNumber?: boolean } = {},
): TextTransport {
  return {
    async send(input) {
      if (options.verifyNumber && !input.address.includes("@lid")) {
        const exists = await client.checkNumber(input.address);
        if (exists === false)
          throw new DeliveryProviderError(
            "WhatsAppBridge",
            "number_not_on_whatsapp",
          );
      }
      const id = await client.send(input.address, input.text);
      return { id, status: "sent" };
    },
  };
}

export type WhatsAppBridgeSupervisor = ReturnType<
  typeof createWhatsAppBridgeSupervisor
>;

/**
 * One bridge per account. `spawn` is a seam: production uses {@link spawnWhatsAppBridge}; tests
 * start a fake bridge without Node dependencies.
 */
export function createWhatsAppBridgeSupervisor(input: {
  sessionRoot: string;
  spawn: (input: {
    accountId: string;
    sessionDir: string;
    port: number;
  }) => Promise<BridgeProcess & { token: string }>;
  idleSeconds?: number;
}) {
  const running = new Map<
    string,
    BridgeProcess & { token: string; baseUrl: string; lastUsed: number }
  >();
  const qr = new Map<string, BridgeQr>();
  const idleSeconds = input.idleSeconds ?? 600;

  async function ensure(accountId: string) {
    const current = running.get(accountId);
    if (current) {
      current.lastUsed = Date.now();
      return {
        baseUrl: current.baseUrl,
        token: current.token,
        qr: qr.get(accountId) ?? null,
      };
    }
    const port = await findFreePort();
    const sessionDir = `${input.sessionRoot}/${accountId}`;
    const started = await input.spawn({ accountId, sessionDir, port });
    const handle = {
      ...started,
      baseUrl: `http://127.0.0.1:${started.port}`,
      lastUsed: Date.now(),
    };
    running.set(accountId, handle);
    void started.exited.then(() => {
      if (running.get(accountId) === handle) running.delete(accountId);
    });
    return {
      baseUrl: handle.baseUrl,
      token: handle.token,
      qr: qr.get(accountId) ?? null,
    };
  }

  function stop(accountId: string): boolean {
    const current = running.get(accountId);
    if (!current) return false;
    running.delete(accountId);
    current.kill();
    return true;
  }

  function sweep(): string[] {
    const cutoff = Date.now() - idleSeconds * 1_000;
    const stopped: string[] = [];
    for (const [accountId, current] of running) {
      if (current.lastUsed <= cutoff) {
        stop(accountId);
        stopped.push(accountId);
      }
    }
    return stopped;
  }

  function setQr(accountId: string, value: string, expiresAt: Date): void {
    qr.set(accountId, { value, expiresAt });
  }

  return {
    ensure,
    stop,
    sweep,
    setQr,
    clearQr: (accountId: string) => qr.delete(accountId),
    qr: (accountId: string) => qr.get(accountId) ?? null,
    isRunning: (accountId: string) => running.has(accountId),
    portOf: (accountId: string) => running.get(accountId)?.port,
    touch: (accountId: string) => {
      const current = running.get(accountId);
      if (current) current.lastUsed = Date.now();
    },
  };
}

/**
 * The real spawner. `--pair-json` makes the bridge print QR/events as JSON lines; stdout is read
 * for the QR only, and the rest is drained. Readiness is `/health`, not the log text.
 */
export async function spawnWhatsAppBridge(input: {
  node: string;
  script: string;
  sessionDir: string;
  port: number;
  token: string;
  onQr?: (qr: string) => void;
  onLoggedOut?: () => void;
  extraEnv?: Record<string, string>;
}): Promise<BridgeProcess & { token: string }> {
  const child = Bun.spawn(
    [
      input.node,
      input.script,
      "--port",
      String(input.port),
      "--session",
      input.sessionDir,
      "--pair-json",
      "--mode",
      "bot",
    ],
    {
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? input.sessionDir,
        WHATSAPP_MODE: "bot",
        // The bridge is a dumb transport: our guards decide who may be answered.
        WHATSAPP_DM_POLICY: "open",
        WHATSAPP_ALLOW_ALL_USERS: "true",
        WHATSAPP_ALLOWED_USERS: "*",
        WHATSAPP_GROUP_POLICY: "disabled",
        OPENBOT_BRIDGE_TOKEN: input.token,
        ...input.extraEnv,
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    },
  );
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let stopped = false;
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (;;) {
          const newline = buffer.indexOf("\n");
          if (newline < 0) break;
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith("{")) continue;
          try {
            const event = JSON.parse(line) as {
              event?: unknown;
              qr?: unknown;
              error?: unknown;
            };
            handleBridgePairEvent(event, input);
          } catch {
            // A log line that merely starts with a brace.
          }
        }
      }
    } catch {
      // The child went away; `exited` reports the code.
    }
  })();
  // Readiness: poll the loopback health endpoint until it answers.
  const started = Date.now();
  for (;;) {
    if (stopped) break;
    if (Date.now() - started > 20_000) {
      child.kill();
      throw new Error("bridge_not_ready");
    }
    try {
      const response = await fetch(`http://127.0.0.1:${input.port}/health`, {
        headers: { authorization: `Bearer ${input.token}` },
      });
      if (response.ok) break;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return {
    port: input.port,
    token: input.token,
    kill: () => {
      stopped = true;
      child.kill();
    },
    exited: child.exited,
  };
}
