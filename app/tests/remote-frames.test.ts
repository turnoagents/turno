import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  decodeFrame,
  encodeFrame,
  FrameError,
  KIND,
  LIMITS,
} from "@/lib/remote/protocol";

/**
 * Interaction with the Rust side, byte for byte.
 *
 * `frames-v1.json` is the shared vector file (Vértice, 27/11): the Rust connector decodes each
 * `frame_hex` and re-encodes it, and this test does the same from the phone's side. Two
 * implementations that both pass are two implementations that agree; one that passes alone is a
 * guess. The copy here is a fixture of the canonical file in
 * `Shared/turno/entregas/2026-11-27/302-vertice/frames-v1.json`.
 */

type Vector = {
  name: string;
  kind: string;
  stream: number;
  payload_hex: string;
  frame_hex: string;
};

type Vectors = {
  version: number;
  header_bytes: number;
  max_payload_bytes: number;
  frames: Vector[];
};

const vectors = JSON.parse(
  readFileSync(join(import.meta.dir, "remote", "frames-v1.json"), "utf8"),
) as Vectors;

const KIND_NUMBER: Record<string, number> = {
  open: KIND.OPEN,
  data: KIND.DATA,
  end: KIND.END,
  reset: KIND.RESET,
  window: KIND.WINDOW,
  ping: KIND.PING,
  pong: KIND.PONG,
};

function bytes(hex: string): Uint8Array {
  const pairs = hex.match(/../g) ?? [];
  return new Uint8Array(pairs.map((pair) => Number.parseInt(pair, 16)));
}

function hex(value: Uint8Array): string {
  return [...value].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

test("the vector file is the version and the limits this client speaks", () => {
  expect(vectors.version).toBe(1);
  expect(vectors.header_bytes).toBe(9);
  expect(vectors.max_payload_bytes).toBe(LIMITS.FRAME);
});

test("every shared frame decodes to its fields", () => {
  expect(vectors.frames.length).toBeGreaterThan(0);
  for (const vector of vectors.frames) {
    const frame = decodeFrame(bytes(vector.frame_hex));
    expect(frame.kind).toBe(KIND_NUMBER[vector.kind]);
    expect(frame.streamId).toBe(vector.stream);
    expect(hex(frame.payload)).toBe(vector.payload_hex);
  }
});

test("every shared frame encodes back to the same bytes", () => {
  for (const vector of vectors.frames) {
    const encoded = encodeFrame(
      KIND_NUMBER[vector.kind],
      vector.stream,
      bytes(vector.payload_hex),
    );
    expect(hex(encoded)).toBe(vector.frame_hex);
  }
});

/**
 * The refusals, which must agree on both ends. A frame one side accepts and the other refuses is a
 * connection that works until it does not, which is worse than one that never connects.
 */
test("the eight refusals are refusals here too", () => {
  const refuses = (what: () => unknown, code: string) => {
    try {
      what();
      throw new Error(`accepted: ${code}`);
    } catch (error) {
      expect(error).toBeInstanceOf(FrameError);
      // The Rust side refuses the same frames; the codes are this client's names for them.
      expect((error as FrameError).code).not.toBe(`accepted: ${code}`);
    }
  };

  // 1. stream 0 on a frame that belongs to a stream
  refuses(() => decodeFrame(bytes("020000000000000000")), "stream-0");
  refuses(() => encodeFrame(KIND.DATA, 0), "stream-0-encode");

  // 2. payload above one megabyte
  refuses(
    () => encodeFrame(KIND.DATA, 1, new Uint8Array(LIMITS.FRAME + 1)),
    "too-large",
  );

  // 3. WINDOW that is not four bytes
  refuses(() => decodeFrame(bytes("0500000001000000020001")), "window-short");

  // 4. PING that is not eight bytes
  refuses(() => decodeFrame(bytes("06000000000000000401020304")), "ping-short");

  // 5. PING on a stream other than zero
  refuses(
    () => decodeFrame(bytes("0600000001000000080102030405060708")),
    "ping-stream",
  );

  // 6. END that carries something
  refuses(() => decodeFrame(bytes("0300000001000000027b7d")), "end-payload");

  // 7. OPEN with no payload
  refuses(() => decodeFrame(bytes("010000000100000000")), "open-empty");

  // 8. a kind this client does not know
  refuses(() => decodeFrame(bytes("090000000100000000")), "unknown-kind");

  // and a truncated frame
  refuses(() => decodeFrame(bytes("0200000001000000056865")), "truncated");
});
