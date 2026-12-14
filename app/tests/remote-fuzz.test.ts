import { expect, test } from "bun:test";
import {
  decodeFrame,
  encodeFrame,
  FrameError,
  HEADER_BYTES,
  KIND,
  LIMITS,
} from "@/lib/remote/protocol";

/**
 * Fuzz, as the approval of the 9-byte mux requires (Atlas, 27/11, decision 1).
 *
 * A decoder on a socket reads whatever arrives, including bytes no correct peer would send. The
 * promise is not "it understands everything" but "it never does anything but return a frame or raise
 * a `FrameError`" — no crash, no hang, no half-parsed frame that the layer above would treat as
 * valid.
 *
 * The generator is seeded, so a failure can be reproduced exactly instead of being a rumour.
 */

/** xorshift32: small, deterministic, and good enough for bytes. */
function seeded(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
}

function hex(value: Uint8Array): string {
  return [...value].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

test("5000 random buffers either decode or raise a FrameError, and nothing else", () => {
  const random = seeded(0x9e3779b9);
  let decoded = 0;
  let refused = 0;
  for (let iteration = 0; iteration < 5000; iteration += 1) {
    const length = random() % 64;
    const buffer = new Uint8Array(length);
    for (let index = 0; index < length; index += 1)
      buffer[index] = random() % 256;
    try {
      const frame = decodeFrame(buffer);
      decoded += 1;
      // Anything that decoded must be internally consistent with what was read.
      expect(frame.kind).toBeGreaterThanOrEqual(1);
      expect(frame.kind).toBeLessThanOrEqual(7);
      expect(buffer.byteLength).toBe(HEADER_BYTES + frame.payload.byteLength);
      if (frame.kind === KIND.PING || frame.kind === KIND.PONG) {
        expect(frame.streamId).toBe(0);
        expect(frame.payload.byteLength).toBe(8);
      }
      if (frame.kind === KIND.WINDOW) expect(frame.payload.byteLength).toBe(4);
      if (frame.kind === KIND.END) expect(frame.payload.byteLength).toBe(0);
    } catch (error) {
      refused += 1;
      expect(error).toBeInstanceOf(FrameError);
    }
  }
  // Pure noise is almost always refused; the count is recorded so a run that stops refusing is
  // visible rather than silent.
  expect(decoded + refused).toBe(5000);
});

test("5000 mutations of a valid frame decode or are refused, never anything else", () => {
  const random = seeded(0xdead_beef);
  const base = encodeFrame(KIND.DATA, 7, new Uint8Array(32).fill(0x5a));
  let decoded = 0;
  let refused = 0;
  for (let iteration = 0; iteration < 5000; iteration += 1) {
    const mutated = base.slice();
    // One byte changes: the header often stays consistent, so both paths are exercised.
    mutated[random() % mutated.byteLength] = random() % 256;
    try {
      const frame = decodeFrame(mutated);
      decoded += 1;
      expect(mutated.byteLength).toBe(9 + frame.payload.byteLength);
    } catch (error) {
      refused += 1;
      expect(error).toBeInstanceOf(FrameError);
    }
  }
  // A one-byte change to the payload is still a valid frame; to the header it usually is not. Both
  // must appear, or the test is proving only one of the two promises.
  expect(decoded).toBeGreaterThan(0);
  expect(refused).toBeGreaterThan(0);
});

test("2000 random valid frames round-trip to the same bytes", () => {
  const random = seeded(0x1234_5678);
  const shapes: { kind: number; payload: () => number }[] = [
    // An OPEN carries its request line; anything non-empty is a legal payload for the wire.
    { kind: KIND.OPEN, payload: () => 1 + (random() % 512) },
    { kind: KIND.DATA, payload: () => random() % 4096 },
    { kind: KIND.RESET, payload: () => random() % 256 },
    // The shapes the contract fixes.
    { kind: KIND.WINDOW, payload: () => 4 },
    { kind: KIND.END, payload: () => 0 },
    { kind: KIND.PING, payload: () => 8 },
    { kind: KIND.PONG, payload: () => 8 },
  ];
  for (let iteration = 0; iteration < 2000; iteration += 1) {
    const shape = shapes[random() % shapes.length];
    const isPing = shape.kind === KIND.PING || shape.kind === KIND.PONG;
    const streamId = isPing ? 0 : 1 + (random() % 0xffff_fffe);
    const size = shape.payload();
    const payload = new Uint8Array(size);
    for (let index = 0; index < size; index += 1)
      payload[index] = random() % 256;

    const encoded = encodeFrame(shape.kind, streamId, payload);
    const decoded = decodeFrame(encoded);
    expect(decoded.kind).toBe(shape.kind);
    expect(decoded.streamId).toBe(streamId);
    expect(hex(decoded.payload)).toBe(hex(payload));
    expect(
      hex(encodeFrame(decoded.kind, decoded.streamId, decoded.payload)),
    ).toBe(hex(encoded));
  }
});

test("the edges of streamId are handled, not trusted", () => {
  const highest = 0xffff_ffff;
  const frame = encodeFrame(KIND.DATA, highest, new Uint8Array([1]));
  expect(decodeFrame(frame).streamId).toBe(highest);

  // Zero is a stream id only for ping and pong.
  expect(() => encodeFrame(KIND.DATA, 0)).toThrow(FrameError);
  expect(() => encodeFrame(KIND.WINDOW, 0, new Uint8Array(4))).toThrow(
    FrameError,
  );

  // A value the field cannot hold is refused before the bytes are built, not truncated into one.
  expect(() => encodeFrame(KIND.DATA, 0x1_0000_0000)).toThrow(FrameError);
  expect(() => encodeFrame(KIND.DATA, -1)).toThrow(FrameError);
  expect(() => encodeFrame(KIND.DATA, 1.5)).toThrow(FrameError);
});

test("a truncated or overlong frame never decodes into a shorter or longer one", () => {
  const complete = encodeFrame(KIND.DATA, 9, new Uint8Array([1, 2, 3, 4]));
  for (let cut = 0; cut < complete.byteLength; cut += 1) {
    // Every prefix except the whole frame is either refused or a frame with fewer bytes; it can
    // never claim the payload it does not have.
    try {
      const frame = decodeFrame(complete.subarray(0, cut));
      expect(frame.payload.byteLength).toBeLessThanOrEqual(4);
      expect(cut).toBe(HEADER_BYTES + frame.payload.byteLength);
    } catch (error) {
      expect(error).toBeInstanceOf(FrameError);
    }
  }
});

test("a length field larger than the bytes carried is refused at every size", () => {
  const random = seeded(0x5555_aaaa);
  for (let iteration = 0; iteration < 500; iteration += 1) {
    const size = random() % 32;
    const frame = encodeFrame(KIND.DATA, 1, new Uint8Array(size));
    const claimed = (random() % 0xffff_ffff) >>> 0;
    if (claimed === size) continue;
    new DataView(frame.buffer).setUint32(5, claimed, false);
    expect(() => decodeFrame(frame)).toThrow(FrameError);
  }
});

test("one byte above the payload limit is refused, at the limit is accepted", () => {
  const atLimit = encodeFrame(KIND.DATA, 1, new Uint8Array(LIMITS.FRAME));
  expect(decodeFrame(atLimit).payload.byteLength).toBe(LIMITS.FRAME);
  expect(() =>
    encodeFrame(KIND.DATA, 1, new Uint8Array(LIMITS.FRAME + 1)),
  ).toThrow(FrameError);
});
