import { randomUUID } from "node:crypto";

/**
 * A signaling room (#302): one account, one computer, at most a computer and one phone.
 *
 * The central never looks inside SDP or candidates; it relays the peer's message and says who is
 * present. A second phone replaces the first, and an empty room is closed after sixty seconds. The
 * room holds sockets and ids only — no content, no code and no key.
 */

export type RoomRole = "computer" | "phone";

export type RoomSocket = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
};

type Member = {
  accountId: string;
  computerId: string;
  role: RoomRole;
  deviceId: string;
  socket: RoomSocket;
  joinedAt: number;
};

type Room = {
  key: string;
  accountId: string;
  computerId: string;
  /** One id for the room, not one per join: both peers sign the same auth sentence. */
  sessionId: string;
  computer?: Member;
  phone?: Member;
  emptyAt?: number;
};

export type RoomJoin = {
  sessionId: string;
  peer: boolean;
  replaced: boolean;
};

export class SignalingRooms {
  readonly #rooms = new Map<string, Room>();
  readonly #bySocket = new Map<RoomSocket, Member>();

  #key(accountId: string, computerId: string): string {
    return `${accountId}:${computerId}`;
  }

  join(input: {
    accountId: string;
    computerId: string;
    role: RoomRole;
    deviceId: string;
    socket: RoomSocket;
    now: number;
  }): RoomJoin {
    const key = this.#key(input.accountId, input.computerId);
    let room = this.#rooms.get(key);
    if (!room) {
      room = {
        key,
        accountId: input.accountId,
        computerId: input.computerId,
        sessionId: randomUUID(),
      };
      this.#rooms.set(key, room);
    }
    room.emptyAt = undefined;
    const member: Member = {
      accountId: input.accountId,
      computerId: input.computerId,
      role: input.role,
      deviceId: input.deviceId,
      socket: input.socket,
      joinedAt: input.now,
    };
    const previous = input.role === "computer" ? room.computer : room.phone;
    let replaced = false;
    if (previous) {
      replaced = true;
      this.#bySocket.delete(previous.socket);
      try {
        previous.socket.send(
          JSON.stringify({
            v: 1,
            type: "peer-left",
            ts: input.now,
            body: { role: previous.role, reason: "replaced" },
          }),
        );
      } finally {
        previous.socket.close(4409, "replaced");
      }
    }
    if (input.role === "computer") room.computer = member;
    else room.phone = member;
    this.#bySocket.set(input.socket, member);
    const other = input.role === "computer" ? room.phone : room.computer;
    if (other) {
      other.socket.send(
        JSON.stringify({
          v: 1,
          type: "peer-joined",
          ts: input.now,
          body: { role: member.role },
        }),
      );
    }
    return {
      sessionId: room.sessionId,
      peer: Boolean(other),
      replaced,
    };
  }

  /** Relays one peer message to the other member of the same room. */
  relay(
    socket: RoomSocket,
    message: string,
    now: number,
  ): { ok: boolean; reason?: "not_in_room" | "no_peer" } {
    const member = this.#bySocket.get(socket);
    if (!member) return { ok: false, reason: "not_in_room" };
    const room = this.#rooms.get(
      this.#key(member.accountId, member.computerId),
    );
    if (!room) return { ok: false, reason: "not_in_room" };
    const other = member.role === "computer" ? room.phone : room.computer;
    if (!other) return { ok: false, reason: "no_peer" };
    other.socket.send(message);
    void now;
    return { ok: true };
  }

  leave(socket: RoomSocket, now: number, reason = "timeout"): void {
    const member = this.#bySocket.get(socket);
    if (!member) return;
    this.#bySocket.delete(socket);
    const room = this.#rooms.get(
      this.#key(member.accountId, member.computerId),
    );
    if (!room) return;
    if (member.role === "computer") room.computer = undefined;
    else room.phone = undefined;
    const other = member.role === "computer" ? room.phone : room.computer;
    if (other) {
      other.socket.send(
        JSON.stringify({
          v: 1,
          type: "peer-left",
          ts: now,
          body: { role: member.role, reason },
        }),
      );
    }
    if (!room.computer && !room.phone) room.emptyAt = now;
  }

  /** Closes rooms that have been empty for the grace period. */
  sweep(now: number, emptyMs = 60_000): number {
    let closed = 0;
    for (const [key, room] of this.#rooms) {
      if (room.emptyAt === undefined) continue;
      if (now - room.emptyAt < emptyMs) continue;
      room.computer?.socket.close(4404, "room empty");
      room.phone?.socket.close(4404, "room empty");
      this.#rooms.delete(key);
      closed++;
    }
    return closed;
  }

  closeRoom(computerId: string, code: number, reason: string): number {
    let closed = 0;
    for (const [key, room] of this.#rooms) {
      if (room.computerId !== computerId) continue;
      for (const member of [room.computer, room.phone]) {
        if (!member) continue;
        this.#bySocket.delete(member.socket);
        try {
          member.socket.close(code, reason);
          closed++;
        } catch {
          // already closing
        }
      }
      this.#rooms.delete(key);
    }
    return closed;
  }

  role(socket: RoomSocket): RoomRole | null {
    return this.#bySocket.get(socket)?.role ?? null;
  }

  roomKey(socket: RoomSocket): string | null {
    const member = this.#bySocket.get(socket);
    return member ? this.#key(member.accountId, member.computerId) : null;
  }

  size(): number {
    return this.#rooms.size;
  }
}
