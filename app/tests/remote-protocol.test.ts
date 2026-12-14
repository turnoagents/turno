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
 * The wire, byte for byte.
 *
 * Everything else in the remote connection is built on these nine bytes: if the header disagreed
 * with the Mac's, nothing above it would fail honestly — requests would hang, sockets would get
 * someone else's frames, and the screen would say "connecting" forever. So the layout is pinned here,
 * including the refusals: a client that guesses at a broken frame is worse than one that stops.
 */

test("a frame is kind, stream, length and payload, big-endian", () => {
  const frame = encodeFrame(KIND.DATA, 0x0102_0304, new Uint8Array([9, 8, 7]));
  expect(frame.byteLength).toBe(HEADER_BYTES + 3);
  const view = new DataView(frame.buffer);
  expect(view.getUint8(0)).toBe(KIND.DATA);
  expect(view.getUint32(1, false)).toBe(0x0102_0304);
  expect(view.getUint32(5, false)).toBe(3);
  expect([...frame.subarray(HEADER_BYTES)]).toEqual([9, 8, 7]);
});

test("a frame survives the round trip, whatever its size", () => {
  for (const size of [0, 1, 255, 4096, 65_536]) {
    const payload = new Uint8Array(size).map((_, index) => index % 251);
    // DATA, because an OPEN must carry its request line and an END must carry nothing.
    const decoded = decodeFrame(encodeFrame(KIND.DATA, 7, payload));
    expect(decoded.kind).toBe(KIND.DATA);
    expect(decoded.streamId).toBe(7);
    expect(decoded.payload).toEqual(payload);
  }
});

test("a stream of zero is not a stream", () => {
  expect(() => encodeFrame(KIND.DATA, 0)).toThrow();
  const frame = encodeFrame(KIND.DATA, 1);
  new DataView(frame.buffer).setUint32(1, 0, false);
  expect(() => decodeFrame(frame)).toThrow();
});

test("a frame that claims more than it carries is refused, not waited for", () => {
  const frame = encodeFrame(KIND.DATA, 1, new Uint8Array([1, 2, 3]));
  new DataView(frame.buffer).setUint32(5, 4, false);
  expect(() => decodeFrame(frame)).toThrow();
});

test("a header shorter than nine bytes is refused", () => {
  try {
    decodeFrame(new Uint8Array([1, 0, 0]));
    throw new Error("it was accepted");
  } catch (error) {
    expect(error).toBeInstanceOf(FrameError);
    expect((error as FrameError).code).toBe("short-header");
  }
});

test("a kind this client does not know is refused", () => {
  const frame = encodeFrame(99, 1);
  expect(() => decodeFrame(frame)).toThrow();
});

test("a payload above one megabyte is refused before it is sent", () => {
  try {
    encodeFrame(KIND.DATA, 1, new Uint8Array(LIMITS.FRAME + 1));
    throw new Error("it was accepted");
  } catch (error) {
    expect(error).toBeInstanceOf(FrameError);
  }
});
