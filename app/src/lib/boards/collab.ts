import {
  BOARD_CURSOR_THROTTLE_MS,
  type BoardAgentHighlight,
  type BoardAskRun,
  type BoardDocument,
  type BoardEdge,
  type BoardNode,
  type BoardPresenceParticipant,
} from "@openbot/shared/boards";
import { useCallback, useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { socketUrl } from "@/lib/socket-url";

/** A request to an agent on this board, as the server tells everybody who has it open. */
export type BoardLiveRun = Pick<
  BoardAskRun,
  "runId" | "agentId" | "status" | "steps"
>;

export type BoardCollabState = {
  agentRun: BoardLiveRun | null;
  connected: boolean;
  participants: BoardPresenceParticipant[];
  agentHighlight: BoardAgentHighlight | null;
  liveVersion: number | null;
  sendCursor: (
    cursor: { x: number; y: number } | null,
    selectedNodeIds?: string[],
  ) => void;
  pushDocument: (document: BoardDocument) => void;
};

function uniqueParticipants(
  participants: BoardPresenceParticipant[],
): BoardPresenceParticipant[] {
  const seen = new Set<string>();
  return participants.filter((person) => {
    const key = `${person.kind}:${person.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function boardWsUrl(boardId: string): string {
  return socketUrl(`/api/boards/${encodeURIComponent(boardId)}/ws`);
}

function readYDoc(ydoc: Y.Doc): BoardDocument {
  const nodesMap = ydoc.getMap<BoardNode>("nodes");
  const edgesMap = ydoc.getMap<BoardEdge>("edges");
  return {
    schemaVersion: 1,
    nodes: [...nodesMap.values()],
    edges: [...edgesMap.values()],
  };
}

function writeYDoc(ydoc: Y.Doc, document: BoardDocument): void {
  ydoc.transact(() => {
    const nodesMap = ydoc.getMap<BoardNode>("nodes");
    const edgesMap = ydoc.getMap<BoardEdge>("edges");
    const nextNodeIds = new Set(document.nodes.map((n) => n.id));
    for (const key of nodesMap.keys()) {
      if (!nextNodeIds.has(key)) nodesMap.delete(key);
    }
    for (const node of document.nodes) {
      nodesMap.set(node.id, node);
    }
    const nextEdgeIds = new Set(document.edges.map((e) => e.id));
    for (const key of edgesMap.keys()) {
      if (!nextEdgeIds.has(key)) edgesMap.delete(key);
    }
    for (const edge of document.edges) {
      edgesMap.set(edge.id, edge);
    }
  }, "local-ui");
}

/**
 * Phase 2 Yjs WebSocket client hook for `/api/boards/:boardId/ws`.
 *
 * - Syncs `Y.Doc` binary updates bidirectionally.
 * - Throttles outbound cursor updates to <= 20 Hz (`BOARD_CURSOR_THROTTLE_MS = 50`).
 * - Tracks live presence ("quem está aqui"), remote cursors, and agent 2 s highlight.
 */
export function useBoardCollab(options: {
  boardId: string;
  enabled?: boolean;
  onRemoteDocument: (doc: BoardDocument, version?: number) => void;
}): BoardCollabState {
  const { boardId, enabled = true, onRemoteDocument } = options;
  const [connected, setConnected] = useState(false);
  const [participants, setParticipants] = useState<BoardPresenceParticipant[]>(
    [],
  );
  const [agentHighlight, setAgentHighlight] =
    useState<BoardAgentHighlight | null>(null);
  const [agentRun, setAgentRun] = useState<BoardLiveRun | null>(null);
  const [liveVersion, setLiveVersion] = useState<number | null>(null);

  const socketRef = useRef<WebSocket | null>(null);
  const ydocRef = useRef<Y.Doc | null>(null);
  const lastCursorSentRef = useRef(0);
  const onRemoteRef = useRef(onRemoteDocument);
  onRemoteRef.current = onRemoteDocument;

  useEffect(() => {
    if (!enabled || !boardId || typeof WebSocket === "undefined") return;

    const ydoc = new Y.Doc();
    ydocRef.current = ydoc;

    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === "remote") return;
      const ws = socketRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(update);
      }
    };
    ydoc.on("update", onUpdate);

    let ws: WebSocket | null = null;
    let highlightTimer: ReturnType<typeof setTimeout> | null = null;

    try {
      ws = new WebSocket(boardWsUrl(boardId));
      ws.binaryType = "arraybuffer";
      socketRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
      };

      ws.onclose = () => {
        setConnected(false);
      };

      ws.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          const bytes = new Uint8Array(event.data);
          Y.applyUpdate(ydoc, bytes, "remote");
          onRemoteRef.current(readYDoc(ydoc));
          return;
        }
        if (typeof event.data !== "string") return;
        let msg: Record<string, unknown> | null = null;
        try {
          msg = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }
        if (!msg) return;

        if (msg.type === "hello") {
          if (typeof msg.version === "number") setLiveVersion(msg.version);
          if (Array.isArray(msg.participants)) {
            setParticipants(
              uniqueParticipants(
                msg.participants as BoardPresenceParticipant[],
              ),
            );
          }
        } else if (msg.type === "presence" && Array.isArray(msg.participants)) {
          setParticipants(
            uniqueParticipants(msg.participants as BoardPresenceParticipant[]),
          );
        } else if (msg.type === "cursor" && typeof msg.userId === "string") {
          setParticipants((prev) => {
            const next = prev.map((p) =>
              p.id === msg.userId
                ? {
                    ...p,
                    cursor:
                      (msg.cursor as { x: number; y: number } | null) ?? null,
                    updatedAt: Date.now(),
                  }
                : p,
            );
            return next;
          });
        } else if (msg.type === "snapshot" && typeof msg.version === "number") {
          setLiveVersion(msg.version);
        } else if (msg.type === "version") {
          if (typeof msg.version === "number") setLiveVersion(msg.version);
          if (msg.document && typeof msg.document === "object") {
            onRemoteRef.current(
              msg.document as BoardDocument,
              typeof msg.version === "number" ? msg.version : undefined,
            );
          }
        } else if (
          msg.type === "agent.step" &&
          typeof msg.runId === "string" &&
          Array.isArray(msg.steps)
        ) {
          setAgentRun({
            runId: msg.runId,
            agentId: String(msg.agentId ?? ""),
            status: msg.status as BoardLiveRun["status"],
            steps: msg.steps as BoardLiveRun["steps"],
          });
        } else if (msg.type === "agent_activity") {
          const agent = msg.agent as BoardPresenceParticipant | undefined;
          const highlight = msg.highlight as BoardAgentHighlight | undefined;
          if (agent) {
            setParticipants((prev) => [
              ...prev.filter((p) => !(p.kind === "agent" && p.id === agent.id)),
              agent,
            ]);
          }
          if (highlight) {
            setAgentHighlight(highlight);
            if (highlightTimer) clearTimeout(highlightTimer);
            const remaining = Math.max(200, highlight.until - Date.now());
            highlightTimer = setTimeout(() => {
              setAgentHighlight(null);
              if (agent) {
                setParticipants((prev) =>
                  prev.filter(
                    (p) => !(p.kind === "agent" && p.id === agent.id),
                  ),
                );
              }
            }, remaining);
          }
        }
      };
    } catch {
      setConnected(false);
    }

    return () => {
      if (highlightTimer) clearTimeout(highlightTimer);
      ydoc.off("update", onUpdate);
      ws?.close();
      socketRef.current = null;
      ydoc.destroy();
      ydocRef.current = null;
      setConnected(false);
      setAgentRun(null);
    };
  }, [boardId, enabled]);

  const sendCursor = useCallback(
    (cursor: { x: number; y: number } | null, selectedNodeIds?: string[]) => {
      const ws = socketRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const now = Date.now();
      if (
        cursor !== null &&
        now - lastCursorSentRef.current < BOARD_CURSOR_THROTTLE_MS
      ) {
        return;
      }
      lastCursorSentRef.current = now;
      ws.send(
        JSON.stringify({
          type: "cursor",
          x: cursor?.x ?? null,
          y: cursor?.y ?? null,
          selectedNodeIds,
        }),
      );
    },
    [],
  );

  const pushDocument = useCallback((document: BoardDocument) => {
    const ydoc = ydocRef.current;
    if (!ydoc) return;
    writeYDoc(ydoc, document);
  }, []);

  return {
    agentRun,
    connected,
    participants,
    agentHighlight,
    liveVersion,
    sendCursor,
    pushDocument,
  };
}
