export type StatusNode = {
  tag?: string;
  attrs?: Record<string, string | undefined>;
  content?: unknown;
};

export type StatusAckSocket = {
  ws: {
    listenerCount(event: string): number;
    on(event: string, listener: (node: StatusNode) => void): void;
  };
  sendMessageAck(node: StatusNode): Promise<unknown>;
};

export function installStatusAck(
  sock: StatusAckSocket,
  options?: { log?: (line: string) => void },
): boolean;
