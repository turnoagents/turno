import { client } from "@/lib/client";
import type { QueuedMessage } from "./queue";

type Attachment = QueuedMessage["attachments"][number];

/**
 * The parked messages of each conversation, kept while this tab lives (#722), plus
 * server-backed queue helpers so every device signed into the same account sees and
 * manages the same queue.
 *
 * A MESSAGE PARKED WHILE THE CONVERSATION IS CONNECTING IS NOT A MESSAGE THE PERSON GAVE UP ON.
 * The queue used to live only in `ConversationView`'s state, and the channel view is keyed on the
 * channel: switching conversations unmounted the view and took the parked message with it, before
 * its turn ever reached the server. Found in the beta.19 soak (channel A had no run and no trace of
 * the message; the person had watched it land on screen).
 *
 * For channels with the server queue active, the server is the source of truth across devices and
 * reloads; this module's map still acts as the local cache when switching channels and as the
 * fallback store when the server queue is unavailable (or in standalone tests). On return the queue
 * is drawn as parked and the usual drain sends it when the conversation is ready — see
 * `ConversationView`.
 */
const queues = new Map<string, readonly QueuedMessage[]>();
const migratedChannels = new Set<string>();

export function loadQueue(
  channelId: string | undefined,
): readonly QueuedMessage[] {
  return channelId ? (queues.get(channelId) ?? []) : [];
}

export function saveQueue(
  channelId: string | undefined,
  queue: readonly QueuedMessage[],
): void {
  if (!channelId) return;
  if (queue.length === 0) queues.delete(channelId);
  else queues.set(channelId, queue);
}

/** Every kept queue gone. For tests, which share one module. */
export function clearQueues(): void {
  queues.clear();
  migratedChannels.clear();
}

type ServerQueuedAttachment = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
};

type ServerQueuedItem = {
  id: string;
  channelId: string;
  userId: string;
  authorName: string | null;
  content: string;
  attachmentIds: string[];
  attachments: ServerQueuedAttachment[];
  commandIds: string[];
  connectionKeys: string[];
  agentId?: string | null;
  state: "queued" | "sending" | "sent" | "cancelled";
  claimedBy: string | null;
  claimedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

type ServerQueueResponse = {
  items: ServerQueuedItem[];
  lastError: string | null;
};

type QueueDraftInput = {
  id?: string;
  text: string;
  attachments: readonly Attachment[];
  commandIds?: readonly string[];
  connectionKeys?: readonly string[];
  agentId?: string | null;
};

function toAttachment(att: ServerQueuedAttachment): Attachment {
  return {
    id: att.id,
    type: att.mimeType.startsWith("image/") ? "image" : "document",
    source: {
      type: "url",
      value: `/api/attachments/${att.id}`,
      mimeType: att.mimeType,
    },
    filename: att.name,
    status: "ready",
    size: att.sizeBytes,
  };
}

function toQueuedMessage(item: ServerQueuedItem): QueuedMessage {
  return {
    id: item.id,
    text: item.content,
    attachments: (item.attachments ?? []).map(toAttachment),
    commandIds: item.commandIds ?? [],
    connectionKeys: item.connectionKeys ?? [],
    agentId: item.agentId ?? null,
    userId: item.userId,
    authorName: item.authorName ?? null,
    state: item.state === "sending" ? "sending" : "queued",
    lastError: item.lastError ?? null,
  };
}

export async function fetchServerQueue(channelId: string): Promise<{
  items: QueuedMessage[];
  lastError: string | null;
}> {
  const res = await client(
    `/api/channels/${encodeURIComponent(channelId)}/queue`,
  );
  const response = (await res.json()) as ServerQueueResponse;
  return {
    items: (response.items ?? []).map(toQueuedMessage),
    lastError: response.lastError ?? null,
  };
}

export async function enqueueServerMessage(
  channelId: string,
  draft: QueueDraftInput,
): Promise<QueuedMessage> {
  const res = await client(
    `/api/channels/${encodeURIComponent(channelId)}/queue`,
    {
      method: "POST",
      body: {
        ...(draft.id ? { id: draft.id } : {}),
        content: draft.text,
        attachmentIds: draft.attachments.map((att) => att.id),
        commandIds: draft.commandIds ?? [],
        connectionKeys: draft.connectionKeys ?? [],
        ...(draft.agentId ? { agentId: draft.agentId } : {}),
      },
    },
  );
  const item = (await res.json()) as ServerQueuedItem;
  return toQueuedMessage(item);
}

export async function editServerQueuedMessage(
  channelId: string,
  itemId: string,
  content: string,
): Promise<QueuedMessage> {
  const res = await client(
    `/api/channels/${encodeURIComponent(channelId)}/queue/${encodeURIComponent(itemId)}`,
    {
      method: "PATCH",
      body: { content },
    },
  );
  const item = (await res.json()) as ServerQueuedItem;
  return toQueuedMessage(item);
}

export async function cancelServerQueuedMessage(
  channelId: string,
  itemId: string,
): Promise<void> {
  await client(
    `/api/channels/${encodeURIComponent(channelId)}/queue/${encodeURIComponent(itemId)}`,
    { method: "DELETE" },
  );
}

/**
 * Claims a queued item so this open browser tab can send it through the normal composer path
 * (with all frontend tools active). Returns `null` when another device or the server won (409/404).
 */
export async function claimServerQueuedMessage(
  channelId: string,
  itemId: string,
): Promise<QueuedMessage | null> {
  try {
    const res = await client(
      `/api/channels/${encodeURIComponent(channelId)}/queue/${encodeURIComponent(itemId)}/claim`,
      { method: "POST", body: {} },
    );
    const item = (await res.json()) as ServerQueuedItem;
    return toQueuedMessage(item);
  } catch {
    return null;
  }
}

export async function confirmServerQueuedMessageSent(
  channelId: string,
  itemId: string,
): Promise<void> {
  await client(
    `/api/channels/${encodeURIComponent(channelId)}/queue/${encodeURIComponent(itemId)}/sent`,
    { method: "POST", body: {} },
  );
}

export async function releaseServerQueuedMessage(
  channelId: string,
  itemId: string,
  error?: string | null,
): Promise<void> {
  await client(
    `/api/channels/${encodeURIComponent(channelId)}/queue/${encodeURIComponent(itemId)}/release`,
    { method: "POST", body: { error: error ?? null } },
  );
}

export async function retryServerQueuedMessage(
  channelId: string,
  itemId: string,
): Promise<QueuedMessage> {
  const res = await client(
    `/api/channels/${encodeURIComponent(channelId)}/queue/${encodeURIComponent(itemId)}/retry`,
    { method: "POST", body: {} },
  );
  const item = (await res.json()) as ServerQueuedItem;
  return toQueuedMessage(item);
}

/**
 * One-time best-effort migration of any legacy browser-local queue entries stored in
 * `localStorage` into the server queue for this channel.
 */
export async function migrateLegacyLocalQueue(
  channelId: string,
): Promise<boolean> {
  if (migratedChannels.has(channelId)) return false;
  migratedChannels.add(channelId);
  if (typeof window === "undefined" || !window.localStorage) return false;
  const legacyKeys = [`openbot:queue:${channelId}`, `turno:queue:${channelId}`];
  let migratedAny = false;
  for (const key of legacyKeys) {
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(key);
    } catch {
      continue;
    }
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (!entry || typeof entry !== "object") continue;
          const record = entry as {
            text?: unknown;
            content?: unknown;
            attachments?: Array<{ id?: string }>;
            attachmentIds?: unknown;
            commandIds?: unknown;
            connectionKeys?: unknown;
          };
          const text =
            typeof record.text === "string"
              ? record.text
              : typeof record.content === "string"
                ? record.content
                : "";
          const attachmentIds = Array.isArray(record.attachmentIds)
            ? record.attachmentIds.filter(
                (id): id is string => typeof id === "string",
              )
            : Array.isArray(record.attachments)
              ? record.attachments
                  .map((att) => att?.id)
                  .filter((id): id is string => typeof id === "string")
              : [];
          if (!text.trim() && attachmentIds.length === 0) continue;
          await client(`/api/channels/${encodeURIComponent(channelId)}/queue`, {
            method: "POST",
            body: {
              content: text,
              attachmentIds,
              commandIds: Array.isArray(record.commandIds)
                ? record.commandIds
                : [],
              connectionKeys: Array.isArray(record.connectionKeys)
                ? record.connectionKeys
                : [],
            },
          });
          migratedAny = true;
        }
      }
      window.localStorage.removeItem(key);
    } catch {
      // Leave malformed or failed legacy entries alone without blocking the chat.
    }
  }
  return migratedAny;
}
