/**
 * Phase 2 Real-Time Collaboration Hub for Collaborative Boards (#789).
 *
 * Uses a dedicated WebSocket endpoint (`/api/boards/:boardId/ws`) backed by Yjs (`Y.Doc` +
 * incremental updates) rather than multiplexing over `ChannelEventHub`:
 * - Binary CRDT updates + high-frequency cursor awareness (up to 20 Hz) would flood the
 *   channel activity event stream (`pg_notify`) and add unnecessary Postgres/JSON overhead.
 * - Each board room maintains one authoritative in-memory `Y.Doc`, enforces the 30-connection cap
 *   (`MAX_BOARD_CONNECTIONS`), snapshots to `board_versions` every 60 s while dirty, on editor
 *   leave, and synchronously before any agent write.
 */

import {
  BOARD_AGENT_HIGHLIGHT_MS,
  BOARD_CURSOR_THROTTLE_MS,
  BOARD_SNAPSHOT_INTERVAL_MS,
  type BoardAgentHighlight,
  type BoardDocument,
  type BoardEdge,
  type BoardNode,
  type BoardPresenceParticipant,
  emptyBoardDocument,
  MAX_BOARD_CONNECTIONS,
  MAX_BOARD_DOCUMENT_BYTES,
} from "@openbot/shared/boards";
import * as Y from "yjs";
import { BoardConnectionLimitError } from "./errors";
import { sanitizeBoardDocument } from "./sanitize";
import type { BoardStore } from "./store";

export type BoardSocketHandle = {
  send(data: string | Uint8Array): unknown;
  close(code?: number, reason?: string): void;
};

export type BoardClientMeta = {
  clientId: string;
  userId: string;
  name: string;
  color: string;
  avatarUrl?: string | null;
  socket: BoardSocketHandle;
  lastCursorAt: number;
};

const PRESENCE_PALETTE = [
  "#E5734A",
  "#38BDF8",
  "#34D399",
  "#FBBF24",
  "#A78BFA",
  "#F472B6",
  "#2DD4BF",
  "#FB923C",
];

export function pickPresenceColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return PRESENCE_PALETTE[Math.abs(hash) % PRESENCE_PALETTE.length]!;
}

/**
 * Projects a `BoardDocument` into a `Y.Doc` using `nodes` and `edges` `Y.Map`s so concurrent
 * edits to distinct nodes/edges merge cleanly via CRDT.
 */
export function writeDocumentToYDoc(doc: Y.Doc, board: BoardDocument): void {
  doc.transact(() => {
    const nodesMap = doc.getMap<BoardNode>("nodes");
    const edgesMap = doc.getMap<BoardEdge>("edges");

    const nextNodeIds = new Set(board.nodes.map((n) => n.id));
    for (const key of nodesMap.keys()) {
      if (!nextNodeIds.has(key)) nodesMap.delete(key);
    }
    for (const node of board.nodes) {
      nodesMap.set(node.id, node);
    }

    const nextEdgeIds = new Set(board.edges.map((e) => e.id));
    for (const key of edgesMap.keys()) {
      if (!nextEdgeIds.has(key)) edgesMap.delete(key);
    }
    for (const edge of board.edges) {
      edgesMap.set(edge.id, edge);
    }
  }, "server-sync");
}

export function readDocumentFromYDoc(doc: Y.Doc): BoardDocument {
  const nodesMap = doc.getMap<BoardNode>("nodes");
  const edgesMap = doc.getMap<BoardEdge>("edges");
  const nodes = [...nodesMap.values()];
  const edges = [...edgesMap.values()];
  return {
    schemaVersion: 1,
    nodes,
    edges,
  };
}

/**
 * Pure cursor throttle guard ensuring cursor broadcasts stay at or below 20 Hz
 * (>= 50 ms between broadcasts per participant).
 */
export function shouldBroadcastCursor(
  lastSentAt: number,
  nowMs: number,
  minIntervalMs = BOARD_CURSOR_THROTTLE_MS,
): boolean {
  return nowMs - lastSentAt >= minIntervalMs;
}

type BoardRoom = {
  boardId: string;
  ydoc: Y.Doc;
  version: number;
  dirty: boolean;
  clients: Map<string, BoardClientMeta>;
  presence: Map<string, BoardPresenceParticipant>;
  snapshotTimer: ReturnType<typeof setInterval> | null;
  lastEditorId: string | null;
};

export type BoardCollabHub = ReturnType<typeof createBoardCollabHub>;

export function createBoardCollabHub(options: {
  store: Pick<BoardStore, "getBoardInternal" | "updateDocument">;
  snapshotIntervalMs?: number;
  maxConnections?: number;
  now?: () => number;
}) {
  const { store } = options;
  const snapshotIntervalMs =
    options.snapshotIntervalMs ?? BOARD_SNAPSHOT_INTERVAL_MS;
  const maxConnections = options.maxConnections ?? MAX_BOARD_CONNECTIONS;
  const now = options.now ?? (() => Date.now());
  const rooms = new Map<string, BoardRoom>();
  const agentCommitListeners = new Set<
    (commit: { boardId: string; agentId: string; reason: string }) => void
  >();

  function broadcastJson(
    room: BoardRoom,
    payload: Record<string, unknown>,
    excludeClientId?: string,
  ): void {
    const encoded = JSON.stringify(payload);
    for (const [id, client] of room.clients) {
      if (excludeClientId && id === excludeClientId) continue;
      try {
        client.socket.send(encoded);
      } catch {
        // Dead socket will be cleaned up on close.
      }
    }
  }

  function broadcastBinary(
    room: BoardRoom,
    bytes: Uint8Array,
    excludeClientId?: string,
  ): void {
    for (const [id, client] of room.clients) {
      if (excludeClientId && id === excludeClientId) continue;
      try {
        client.socket.send(bytes);
      } catch {
        // Dead socket will be cleaned up on close.
      }
    }
  }

  function broadcastPresence(room: BoardRoom): void {
    broadcastJson(room, {
      type: "presence",
      participants: [...room.presence.values()],
    });
  }

  async function persistSnapshot(
    room: BoardRoom,
    reason: string,
  ): Promise<number> {
    if (!room.dirty) return room.version;
    const rawDoc = readDocumentFromYDoc(room.ydoc);
    const sanitized = sanitizeBoardDocument(rawDoc);
    try {
      const saved = await store.updateDocument({
        boardId: room.boardId,
        expectedVersion: room.version,
        document: sanitized,
        authorKind: "person",
        authorId: room.lastEditorId ?? "collab-room",
        reason,
      });
      room.version = saved.version.version;
      room.dirty = false;
      broadcastJson(room, {
        type: "snapshot",
        version: room.version,
        reason,
      });
      return room.version;
    } catch {
      // If a concurrent REST/agent write bumped the version, re-sync version metadata.
      const latest = await store.getBoardInternal(room.boardId);
      if (latest) {
        room.version = latest.currentVersion;
      }
      return room.version;
    }
  }

  async function getOrCreateRoom(boardId: string): Promise<BoardRoom> {
    const existing = rooms.get(boardId);
    if (existing) return existing;

    const loaded = await store.getBoardInternal(boardId);
    const ydoc = new Y.Doc();
    writeDocumentToYDoc(ydoc, loaded?.document ?? emptyBoardDocument());

    const room: BoardRoom = {
      boardId,
      ydoc,
      version: loaded?.currentVersion ?? 1,
      dirty: false,
      clients: new Map(),
      presence: new Map(),
      snapshotTimer: null,
      lastEditorId: null,
    };

    room.snapshotTimer = setInterval(() => {
      if (room.dirty) {
        void persistSnapshot(room, "snapshot colaborativo (60s)");
      }
    }, snapshotIntervalMs);
    room.snapshotTimer.unref?.();

    rooms.set(boardId, room);
    return room;
  }

  function cleanupRoomIfEmpty(room: BoardRoom): void {
    if (room.clients.size > 0) return;
    if (room.snapshotTimer) {
      clearInterval(room.snapshotTimer);
      room.snapshotTimer = null;
    }
    room.ydoc.destroy();
    rooms.delete(room.boardId);
  }

  return {
    connectionCount(boardId: string): number {
      return rooms.get(boardId)?.clients.size ?? 0;
    },

    async join(input: {
      boardId: string;
      clientId: string;
      userId: string;
      name: string;
      avatarUrl?: string | null;
      socket: BoardSocketHandle;
    }): Promise<void> {
      const room = await getOrCreateRoom(input.boardId);
      if (room.clients.size >= maxConnections) {
        throw new BoardConnectionLimitError(maxConnections);
      }

      const color = pickPresenceColor(input.userId);
      const client: BoardClientMeta = {
        clientId: input.clientId,
        userId: input.userId,
        name: input.name,
        color,
        avatarUrl: input.avatarUrl ?? null,
        socket: input.socket,
        lastCursorAt: 0,
      };
      room.clients.set(input.clientId, client);
      room.presence.set(input.clientId, {
        id: input.userId,
        kind: "person",
        name: input.name,
        color,
        avatarUrl: input.avatarUrl ?? null,
        cursor: null,
        updatedAt: now(),
      });

      // Send initial Yjs state vector / full update as binary + metadata JSON.
      const fullUpdate = Y.encodeStateAsUpdate(room.ydoc);
      input.socket.send(
        JSON.stringify({
          type: "hello",
          boardId: room.boardId,
          version: room.version,
          clientId: input.clientId,
          color,
          participants: [...room.presence.values()],
        }),
      );
      input.socket.send(fullUpdate);
      broadcastPresence(room);
    },

    async handleMessage(
      boardId: string,
      clientId: string,
      raw: string | Uint8Array | ArrayBuffer,
    ): Promise<void> {
      const room = rooms.get(boardId);
      if (!room) return;
      const client = room.clients.get(clientId);
      if (!client) return;

      /*
       * A frame larger than a document plus room for the CRDT framing is refused before Yjs sees
       * it. Bun's own payload limit (16 MB) keeps a single write from taking the process down, and
       * this keeps one client from bloating a board's in-memory Y.Doc past what a board may hold.
       */
      const maxFrameBytes = MAX_BOARD_DOCUMENT_BYTES + 64 * 1024;
      if (
        typeof raw === "string"
          ? raw.length > 64 * 1024
          : raw.byteLength > maxFrameBytes
      )
        return;

      // Binary frame = Yjs CRDT update
      if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) {
        const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
        if (bytes.byteLength === 0) return;
        try {
          Y.applyUpdate(room.ydoc, bytes, clientId);
          room.dirty = true;
          room.lastEditorId = client.userId;
          broadcastBinary(room, bytes, clientId);
        } catch {
          // Ignore malformed CRDT frame without crashing the room.
        }
        return;
      }

      // Text frame = presence / cursor / manual flush control message
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== "object") return;

      if (parsed.type === "cursor") {
        const ts = now();
        if (!shouldBroadcastCursor(client.lastCursorAt, ts)) return;
        client.lastCursorAt = ts;
        const x =
          typeof parsed.x === "number" && Number.isFinite(parsed.x)
            ? parsed.x
            : null;
        const y =
          typeof parsed.y === "number" && Number.isFinite(parsed.y)
            ? parsed.y
            : null;
        const existing = room.presence.get(clientId);
        if (existing) {
          existing.cursor = x !== null && y !== null ? { x, y } : null;
          existing.selectedNodeIds = Array.isArray(parsed.selectedNodeIds)
            ? parsed.selectedNodeIds.filter(
                (id): id is string => typeof id === "string",
              )
            : undefined;
          existing.updatedAt = ts;
        }
        broadcastJson(
          room,
          {
            type: "cursor",
            clientId,
            userId: client.userId,
            name: client.name,
            color: client.color,
            cursor: x !== null && y !== null ? { x, y } : null,
          },
          clientId,
        );
      }
    },

    async leave(boardId: string, clientId: string): Promise<void> {
      const room = rooms.get(boardId);
      if (!room) return;
      room.clients.delete(clientId);
      room.presence.delete(clientId);
      if (room.dirty) {
        await persistSnapshot(room, "snapshot ao sair do quadro");
      }
      broadcastPresence(room);
      cleanupRoomIfEmpty(room);
    },

    /**
     * Flushes any pending collaborative edits to `board_versions` before an agent writes,
     * so agent edits never clobber unsaved real-time human edits.
     */
    async flushBeforeAgentWrite(boardId: string): Promise<number | null> {
      const room = rooms.get(boardId);
      if (!room) return null;
      return persistSnapshot(room, "snapshot antes da escrita do agente");
    },

    /**
     * Pushes a newly persisted version (from an agent tool or REST save) into the active Yjs
     * room and optionally broadcasts the agent's cursor + 2-second highlight over edited nodes.
     */
    /** Told of every write an agent makes on a board, whether or not somebody has it open. */
    onAgentCommit(
      listener: (commit: {
        boardId: string;
        agentId: string;
        reason: string;
      }) => void,
    ): void {
      agentCommitListeners.add(listener);
    },

    /** Broadcasts a structured JSON event (such as `agent.step` in Q1) to all clients in a board room. */
    broadcastEvent(boardId: string, payload: Record<string, unknown>): void {
      const room = rooms.get(boardId);
      if (!room) return;
      broadcastJson(room, payload);
    },

    notifyVersionCommitted(input: {
      boardId: string;
      version: number;
      document: BoardDocument;
      agent?: {
        id: string;
        name: string;
        avatarUrl?: string | null;
        editedNodeIds: string[];
        cursor?: { x: number; y: number } | null;
        /** What this write did, in the agent's words. */
        reason?: string;
      };
    }): void {
      if (input.agent?.reason)
        for (const listener of agentCommitListeners)
          listener({
            boardId: input.boardId,
            agentId: input.agent.id,
            reason: input.agent.reason,
          });
      const room = rooms.get(input.boardId);
      if (!room) return;
      writeDocumentToYDoc(room.ydoc, input.document);
      room.version = input.version;
      room.dirty = false;

      const update = Y.encodeStateAsUpdate(room.ydoc);
      broadcastBinary(room, update);
      broadcastJson(room, {
        type: "version",
        version: input.version,
        document: input.document,
      });

      if (input.agent) {
        const highlight: BoardAgentHighlight = {
          agentId: input.agent.id,
          agentName: input.agent.name,
          nodeIds: input.agent.editedNodeIds,
          until: now() + BOARD_AGENT_HIGHLIGHT_MS,
        };
        broadcastJson(room, {
          type: "agent_activity",
          agent: {
            id: input.agent.id,
            kind: "agent",
            name: input.agent.name,
            color: pickPresenceColor(`agent:${input.agent.id}`),
            avatarUrl: input.agent.avatarUrl ?? null,
            cursor: input.agent.cursor ?? null,
            updatedAt: now(),
          } satisfies BoardPresenceParticipant,
          highlight,
        });
      }
    },

    stop(): void {
      for (const room of rooms.values()) {
        if (room.snapshotTimer) clearInterval(room.snapshotTimer);
        room.ydoc.destroy();
      }
      rooms.clear();
    },
  };
}
