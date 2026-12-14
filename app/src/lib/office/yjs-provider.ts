import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import * as Y from "yjs";
import { type OfficeCollabPresence, toViewPresence } from "@/lib/office/view";
import { socketUrl } from "@/lib/socket-url";

export interface OfficeYjsProviderOptions {
  docId: string;
  user?: { id?: string; name?: string; color?: string };
  onPresence?: (presence: OfficeCollabPresence[]) => void;
  onVersionSaved?: () => void;
  onAgentConflict?: (message: string) => void;
  onConnectionChange?: (connected: boolean) => void;
  /**
   * The server replayed the room state. `seed` is true when this peer alone may
   * write the first body of a still-empty document.
   */
  onSynced?: (seed: boolean) => void;
}

const REMOTE_ORIGIN = "office-ws-remote";

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Lightweight Yjs + Awareness WebSocket provider over the existing
 * `/api/office/:docId/ws` room protocol (`yjs_update`, `awareness`, `cursor`,
 * `presence`, `version_saved`, `agent_conflict`).
 *
 * Compatible with `@tiptap/extension-collaboration-caret` (which reads
 * `provider.awareness` and `provider.doc`).
 */
export class OfficeYjsProvider {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  private readonly options: OfficeYjsProviderOptions;
  private ws: WebSocket | null = null;
  private destroyed = false;
  private pendingUpdates: string[] = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: OfficeYjsProviderOptions) {
    this.options = options;
    this.doc = new Y.Doc();
    this.awareness = new Awareness(this.doc);

    if (options.user) {
      this.awareness.setLocalStateField("user", {
        id: options.user.id ?? "local",
        name: options.user.name ?? "Você",
        color: options.user.color ?? "#0284C7",
      });
    }

    this.doc.on("update", this.handleLocalDocUpdate);
    this.awareness.on("update", this.handleLocalAwarenessUpdate);
    this.connect();
  }

  private connect(): void {
    if (this.destroyed || typeof window === "undefined") return;
    const url = socketUrl(
      `/api/office/${encodeURIComponent(this.options.docId)}/ws`,
    );
    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        if (this.destroyed) {
          ws.close();
          return;
        }
        this.options.onConnectionChange?.(true);
        // Flush any queued offline Yjs updates.
        while (
          this.pendingUpdates.length > 0 &&
          ws.readyState === WebSocket.OPEN
        ) {
          const next = this.pendingUpdates.shift();
          if (next) {
            ws.send(JSON.stringify({ type: "yjs_update", updateBase64: next }));
          }
        }
        // Broadcast local awareness so peers see our caret/name immediately.
        const awarenessBytes = encodeAwarenessUpdate(this.awareness, [
          this.doc.clientID,
        ]);
        if (awarenessBytes.byteLength > 0 && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: "awareness",
              updateBase64: uint8ToBase64(awarenessBytes),
            }),
          );
        }
      };

      ws.onclose = () => {
        this.options.onConnectionChange?.(false);
        if (!this.destroyed) {
          this.reconnectTimer = setTimeout(() => this.connect(), 2000);
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (
            msg?.type === "yjs_update" &&
            typeof msg.updateBase64 === "string"
          ) {
            const bytes = base64ToUint8(msg.updateBase64);
            Y.applyUpdate(this.doc, bytes, REMOTE_ORIGIN);
          } else if (
            msg?.type === "awareness" &&
            typeof msg.updateBase64 === "string"
          ) {
            const bytes = base64ToUint8(msg.updateBase64);
            applyAwarenessUpdate(this.awareness, bytes, REMOTE_ORIGIN);
          } else if (msg?.type === "synced") {
            this.options.onSynced?.(msg.seed === true);
          } else if (msg?.type === "presence" && Array.isArray(msg.presence)) {
            this.options.onPresence?.(toViewPresence(msg.presence));
          } else if (
            msg?.type === "version_created" ||
            msg?.type === "version_saved" ||
            msg?.type === "comment_created"
          ) {
            this.options.onVersionSaved?.();
          } else if (msg?.type === "agent_conflict") {
            const message =
              typeof msg.conflict?.message === "string"
                ? msg.conflict.message
                : typeof msg.message === "string"
                  ? msg.message
                  : "O agente tentou editar enquanto você digitava. Sua edição foi mantida.";
            this.options.onAgentConflict?.(message);
          }
        } catch {
          // Ignore malformed WS frames.
        }
      };
    } catch {
      this.options.onConnectionChange?.(false);
    }
  }

  private readonly handleLocalDocUpdate = (
    update: Uint8Array,
    origin: unknown,
  ): void => {
    if (origin === REMOTE_ORIGIN || this.destroyed) return;
    const updateBase64 = uint8ToBase64(update);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "yjs_update", updateBase64 }));
    } else {
      this.pendingUpdates.push(updateBase64);
    }
  };

  private readonly handleLocalAwarenessUpdate = (
    {
      added,
      updated,
      removed,
    }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ): void => {
    if (origin === REMOTE_ORIGIN || this.destroyed) return;
    const changed = [...added, ...updated, ...removed];
    if (changed.length === 0) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const encoded = encodeAwarenessUpdate(this.awareness, changed);
      this.ws.send(
        JSON.stringify({
          type: "awareness",
          updateBase64: uint8ToBase64(encoded),
        }),
      );
    }
  };

  sendCursor(cursor: {
    sheetId?: string;
    cellRef?: string;
    blockId?: string;
  }): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "cursor", cursor }));
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.doc.off("update", this.handleLocalDocUpdate);
    this.awareness.off("update", this.handleLocalAwarenessUpdate);
    this.awareness.destroy();
    this.ws?.close();
    this.ws = null;
    this.doc.destroy();
  }
}
