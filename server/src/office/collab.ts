import * as Y from "yjs";
import {
  MAX_YJS_STATE_BYTES,
  type OfficeActorKind,
  type OfficeAgentConflict,
  type OfficeDiffSummary,
  type OfficePresenceEntry,
  type OfficeSheetLockRecord,
} from "../../../shared/office.js";
import type { OfficeActorContext, OfficeStore } from "./store.js";

export type OfficeCollabEvent =
  | {
      type: "presence";
      documentId: string;
      presence: OfficePresenceEntry[];
    }
  | {
      type: "yjs_update";
      documentId: string;
      updateBase64: string;
      actorId: string;
      seq: number;
    }
  | {
      type: "awareness";
      documentId: string;
      updateBase64: string;
      actorId: string;
    }
  | {
      type: "version_saved";
      documentId: string;
      versionNumber: number;
      actorId: string;
      actorName: string;
      actorKind: OfficeActorKind;
      summary: string;
      diff: OfficeDiffSummary;
    }
  | {
      type: "sheet_lock";
      documentId: string;
      locks: OfficeSheetLockRecord[];
    }
  | {
      type: "agent_progress";
      documentId: string;
      agentId: string;
      agentName: string;
      step: number;
      totalSteps: number;
      label: string;
      sheetId?: string;
      cellRef?: string;
    }
  | {
      type: "agent_conflict";
      documentId: string;
      conflict: OfficeAgentConflict;
    }
  | {
      /**
       * Sent once per join, right after the stored state: the client may now edit.
       * `seed` is true for exactly one peer while the document body is still empty,
       * so two people opening a new file at once never both write its first content.
       */
      type: "synced";
      documentId: string;
      seed: boolean;
    };

export interface OfficeSocketPeer {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

interface RoomPeer {
  peerId: string;
  actor: OfficeActorContext;
  socket: OfficeSocketPeer;
  presence: OfficePresenceEntry;
}

interface OfficeRoom {
  documentId: string;
  peers: Map<string, RoomPeer>;
  agentPresence: Map<string, OfficePresenceEntry>;
  updates: string[];
  seq: number;
  ydoc: Y.Doc;
  seeded: Promise<void> | null;
  /** The peer asked to write the first document body, until it does or leaves. */
  seedClaimant: string | null;
}

const PRESENCE_PALETTE = [
  "#059669",
  "#0284C7",
  "#7C3AED",
  "#D97706",
  "#DB2777",
  "#0D9488",
];

function colorForActor(actorId: string): string {
  let hash = 0;
  for (let i = 0; i < actorId.length; i += 1) {
    hash = (hash * 31 + actorId.charCodeAt(i)) | 0;
  }
  return PRESENCE_PALETTE[Math.abs(hash) % PRESENCE_PALETTE.length];
}

export interface OfficeCollabHub {
  join(input: {
    documentId: string;
    peerId: string;
    actor: OfficeActorContext;
    socket: OfficeSocketPeer;
  }): Promise<
    | { ok: true; presence: OfficePresenceEntry[] }
    | { ok: false; closeCode: number }
  >;

  leave(documentId: string, peerId: string): void;

  updatePresence(
    documentId: string,
    peerId: string,
    patch: Partial<
      Pick<
        OfficePresenceEntry,
        "sheetId" | "cellRef" | "blockId" | "statusText"
      >
    >,
  ): void;

  setAgentPresence(
    documentId: string,
    entry: Omit<OfficePresenceEntry, "color" | "updatedAt"> | null,
    agentId: string,
  ): void;

  applyYjsUpdate(input: {
    documentId: string;
    actor: OfficeActorContext;
    updateBase64: string;
    senderPeerId?: string;
  }): Promise<{ ok: true; seq: number } | { ok: false; code: string }>;

  applyAwarenessUpdate(input: {
    documentId: string;
    actor: OfficeActorContext;
    updateBase64: string;
    senderPeerId?: string;
  }): void;

  publishAgentYjsMutation(input: {
    documentId: string;
    actor: OfficeActorContext;
    mutate: (ydoc: Y.Doc) => void;
  }): Promise<void>;

  broadcast(
    documentId: string,
    event: OfficeCollabEvent,
    excludePeerId?: string,
  ): void;

  getPresence(documentId: string): OfficePresenceEntry[];

  getRoomUpdates(documentId: string): string[];

  /** The merged Yjs state of a room, base64-encoded, for a fresh connection or a test. */
  getMergedYjsState(documentId: string): string | null;
}

export function createOfficeCollabHub(store: OfficeStore): OfficeCollabHub {
  const rooms = new Map<string, OfficeRoom>();

  function getOrCreateRoom(documentId: string): OfficeRoom {
    let room = rooms.get(documentId);
    if (!room) {
      room = {
        documentId,
        peers: new Map(),
        agentPresence: new Map(),
        updates: [],
        seq: 0,
        ydoc: new Y.Doc(),
        seeded: null,
        seedClaimant: null,
      };
      rooms.set(documentId, room);
    }
    return room;
  }

  function snapshotPresence(room: OfficeRoom): OfficePresenceEntry[] {
    return [
      ...Array.from(room.peers.values()).map((p) => p.presence),
      ...Array.from(room.agentPresence.values()),
    ];
  }

  async function ensureRoomState(
    room: OfficeRoom,
    documentId: string,
    actor: OfficeActorContext,
  ): Promise<void> {
    // A second join waits for the first load, so it never sees a half-loaded room.
    room.seeded ??= (async () => {
      const saved = await store
        .loadYjsState(documentId, actor)
        .catch(() => null);
      if (!saved) return;
      try {
        Y.applyUpdate(room.ydoc, Buffer.from(saved, "base64"));
      } catch {
        // A corrupt stored update starts the room empty; it is never sent to a client.
      }
    })();
    await room.seeded;
  }

  /** Whether this peer should write the first body of a still-empty document. */
  function claimSeed(room: OfficeRoom, peerId: string): boolean {
    if (room.ydoc.getXmlFragment("default").length > 0) {
      room.seedClaimant = null;
      return false;
    }
    if (room.seedClaimant && room.peers.has(room.seedClaimant)) return false;
    room.seedClaimant = peerId;
    return true;
  }

  function mergedState(room: OfficeRoom): string | null {
    const state = Y.encodeStateAsUpdate(room.ydoc);
    return state.byteLength > 0 ? Buffer.from(state).toString("base64") : null;
  }

  function broadcastToRoom(
    documentId: string,
    event: OfficeCollabEvent,
    excludePeerId?: string,
  ): void {
    const room = rooms.get(documentId);
    if (!room) return;
    const payload = JSON.stringify(event);
    for (const [peerId, peer] of room.peers.entries()) {
      if (excludePeerId && peerId === excludePeerId) continue;
      try {
        peer.socket.send(payload);
      } catch {
        room.peers.delete(peerId);
      }
    }
  }

  return {
    async join(input) {
      const role = await store.resolveAccess(input.documentId, input.actor);
      if (!role) {
        // Strict auth: unauthorized WebSocket connections close with 4404 without leaking existence.
        input.socket.close(4404, "Not found");
        return { ok: false, closeCode: 4404 };
      }

      const room = getOrCreateRoom(input.documentId);
      const presence: OfficePresenceEntry = {
        actorId: input.actor.id,
        actorName: input.actor.name,
        actorKind: input.actor.kind,
        color: colorForActor(input.actor.id),
        updatedAt: new Date().toISOString(),
      };
      room.peers.set(input.peerId, {
        peerId: input.peerId,
        actor: input.actor,
        socket: input.socket,
        presence,
      });

      // Replay the merged Yjs state, so a second connection converges with the first.
      await ensureRoomState(room, input.documentId, input.actor);
      const savedState = mergedState(room);
      if (savedState) {
        input.socket.send(
          JSON.stringify({
            type: "yjs_update",
            documentId: input.documentId,
            updateBase64: savedState,
            actorId: "system",
            seq: room.seq,
          } satisfies OfficeCollabEvent),
        );
      }
      input.socket.send(
        JSON.stringify({
          type: "synced",
          documentId: input.documentId,
          seed: claimSeed(room, input.peerId),
        } satisfies OfficeCollabEvent),
      );

      const allPresence = snapshotPresence(room);
      broadcastToRoom(input.documentId, {
        type: "presence",
        documentId: input.documentId,
        presence: allPresence,
      });

      return { ok: true, presence: allPresence };
    },

    leave(documentId, peerId) {
      const room = rooms.get(documentId);
      if (!room) return;
      room.peers.delete(peerId);
      if (room.seedClaimant === peerId) room.seedClaimant = null;
      broadcastToRoom(documentId, {
        type: "presence",
        documentId,
        presence: snapshotPresence(room),
      });
      if (room.peers.size === 0 && room.agentPresence.size === 0) {
        rooms.delete(documentId);
      }
    },

    updatePresence(documentId, peerId, patch) {
      const room = rooms.get(documentId);
      const peer = room?.peers.get(peerId);
      if (!room || !peer) return;
      peer.presence = {
        ...peer.presence,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      broadcastToRoom(documentId, {
        type: "presence",
        documentId,
        presence: snapshotPresence(room),
      });
    },

    setAgentPresence(documentId, entry, agentId) {
      const room = getOrCreateRoom(documentId);
      if (!entry) {
        room.agentPresence.delete(agentId);
      } else {
        room.agentPresence.set(agentId, {
          ...entry,
          color: colorForActor(agentId),
          updatedAt: new Date().toISOString(),
        });
      }
      broadcastToRoom(documentId, {
        type: "presence",
        documentId,
        presence: snapshotPresence(room),
      });
    },

    async applyYjsUpdate(input) {
      const role = await store.resolveAccess(input.documentId, input.actor);
      if (!role || (role !== "owner" && role !== "edit")) {
        return { ok: false, code: "FORBIDDEN" };
      }

      const bytes = Buffer.from(input.updateBase64, "base64");
      if (bytes.byteLength > MAX_YJS_STATE_BYTES) {
        return { ok: false, code: "YJS_STATE_TOO_LARGE" };
      }

      const room = getOrCreateRoom(input.documentId);
      await ensureRoomState(room, input.documentId, input.actor);
      try {
        Y.applyUpdate(room.ydoc, bytes);
      } catch {
        return { ok: false, code: "INVALID_UPDATE" };
      }
      const merged = mergedState(room);
      if (!merged || Buffer.byteLength(merged) > MAX_YJS_STATE_BYTES) {
        return { ok: false, code: "YJS_STATE_TOO_LARGE" };
      }

      room.seq += 1;
      room.updates.push(input.updateBase64);

      // Compact updates in memory so state never grows unbounded.
      if (room.updates.length > 64) {
        room.updates = room.updates.slice(-16);
      }

      await store.saveYjsState({
        documentId: input.documentId,
        actor: input.actor,
        stateBase64: merged,
      });

      broadcastToRoom(
        input.documentId,
        {
          type: "yjs_update",
          documentId: input.documentId,
          updateBase64: input.updateBase64,
          actorId: input.actor.id,
          seq: room.seq,
        },
        input.senderPeerId,
      );

      return { ok: true, seq: room.seq };
    },

    applyAwarenessUpdate(input) {
      if (!input.updateBase64 || input.updateBase64.length > 64 * 1024) return;
      broadcastToRoom(
        input.documentId,
        {
          type: "awareness",
          documentId: input.documentId,
          updateBase64: input.updateBase64,
          actorId: input.actor.id,
        },
        input.senderPeerId,
      );
    },

    async publishAgentYjsMutation(input) {
      const room = getOrCreateRoom(input.documentId);
      await ensureRoomState(room, input.documentId, input.actor);
      const beforeSv = Y.encodeStateVector(room.ydoc);
      room.ydoc.transact(() => {
        input.mutate(room.ydoc);
      }, "agent");
      const delta = Y.encodeStateAsUpdate(room.ydoc, beforeSv);
      if (delta.byteLength === 0) return;
      const deltaBase64 = Buffer.from(delta).toString("base64");
      const merged = mergedState(room);
      if (merged && Buffer.byteLength(merged) <= MAX_YJS_STATE_BYTES) {
        room.seq += 1;
        room.updates.push(deltaBase64);
        if (room.updates.length > 64) {
          room.updates = room.updates.slice(-16);
        }
        await store
          .saveYjsState({
            documentId: input.documentId,
            actor: input.actor,
            stateBase64: merged,
          })
          .catch(() => {});
        broadcastToRoom(input.documentId, {
          type: "yjs_update",
          documentId: input.documentId,
          updateBase64: deltaBase64,
          actorId: input.actor.id,
          seq: room.seq,
        });
      }
    },

    broadcast: broadcastToRoom,

    getPresence(documentId) {
      const room = rooms.get(documentId);
      return room ? snapshotPresence(room) : [];
    },

    getRoomUpdates(documentId) {
      return [...(rooms.get(documentId)?.updates ?? [])];
    },

    getMergedYjsState(documentId) {
      const room = rooms.get(documentId);
      return room ? mergedState(room) : null;
    },
  };
}
