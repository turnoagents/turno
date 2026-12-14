/**
 * #676: a top-level <status> stanza must be acked exactly once, with the attributes Baileys builds.
 *
 * Baileys 7.0.0-rc13 registers no `CB:status` handler, so the stanza never gets its ack and
 * WhatsApp holds the inbound queue until the stream errors about 50 minutes later. The port of
 * Hermes #163675 installs the listener on the socket; this test feeds the decoded node through the
 * same event and checks the ack Baileys' `sendMessageAck` would write (id, to=from, class=status,
 * plus type and participant/recipient), without a real number or a live WhatsApp server.
 */

import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
  installStatusAck,
  type StatusAckSocket,
  type StatusNode,
} from "../vendor/whatsapp-bridge/status_ack.js";

const STATUS_NODE: StatusNode = {
  tag: "status",
  attrs: {
    id: "3EB0STATUS1",
    from: "15550002222@s.whatsapp.net",
    type: "media",
    t: "1764700000",
    participant: "15550002222@s.whatsapp.net",
  },
  content: [
    { tag: "enc", attrs: { v: "2", type: "skmsg" }, content: "ignored" },
  ],
};

type Ack = Record<string, string>;

/**
 * The ack Baileys' `sendMessageAck` writes for a decoded node (buildAckStanza): id and class are
 * always present, `to` is the stanza's `from`, and the optional attributes travel when they exist.
 */
class FakeSocket {
  readonly ws = new EventEmitter();
  readonly acks: Ack[] = [];
  fail = false;

  sendMessageAck(node: StatusNode): Promise<unknown> {
    if (this.fail) return Promise.reject(new Error("socket closed"));
    const attrs = node.attrs ?? {};
    const ack: Ack = {
      id: attrs.id ?? "",
      to: attrs.from ?? "",
      class: "status",
    };
    for (const field of ["type", "participant", "recipient"] as const) {
      const value = attrs[field];
      if (value) ack[field] = value;
    }
    this.acks.push(ack);
    return Promise.resolve();
  }
}

const asSocket = (socket: FakeSocket) => socket as unknown as StatusAckSocket;

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("top-level <status> ack", () => {
  test("acks once with the reference attributes, even when installed twice", async () => {
    const socket = new FakeSocket();
    expect(installStatusAck(asSocket(socket))).toBe(true);
    expect(installStatusAck(asSocket(socket))).toBe(false);
    expect(socket.ws.listenerCount("CB:status")).toBe(1);

    socket.ws.emit("CB:status", STATUS_NODE);
    await settle();

    expect(socket.acks).toEqual([
      {
        id: "3EB0STATUS1",
        to: "15550002222@s.whatsapp.net",
        class: "status",
        type: "media",
        participant: "15550002222@s.whatsapp.net",
      },
    ]);
  });

  test("carries recipient when the stanza has one", async () => {
    const socket = new FakeSocket();
    installStatusAck(asSocket(socket));
    socket.ws.emit("CB:status", {
      ...STATUS_NODE,
      attrs: {
        ...STATUS_NODE.attrs,
        participant: undefined,
        recipient: "15550003333@s.whatsapp.net",
      },
    });
    await settle();

    expect(socket.acks[0]).toMatchObject({
      id: "3EB0STATUS1",
      to: "15550002222@s.whatsapp.net",
      class: "status",
      type: "media",
      recipient: "15550003333@s.whatsapp.net",
    });
    expect(socket.acks[0]).not.toHaveProperty("participant");
  });

  test("does not add a second listener on a release that already handles CB:status", async () => {
    const socket = new FakeSocket();
    socket.ws.on("CB:status", () => undefined);
    expect(installStatusAck(asSocket(socket))).toBe(false);
    socket.ws.emit("CB:status", STATUS_NODE);
    await settle();
    expect(socket.acks).toEqual([]);
    expect(socket.ws.listenerCount("CB:status")).toBe(1);
  });

  test("a failed ack is logged, not an unhandled rejection", async () => {
    const socket = new FakeSocket();
    socket.fail = true;
    const logs: string[] = [];
    installStatusAck(asSocket(socket), { log: (line) => logs.push(line) });
    socket.ws.emit("CB:status", STATUS_NODE);
    await settle();

    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("failed to ack <status> stanza 3EB0STATUS1");
    expect(logs[0]).toContain("socket closed");
  });
});
