/**
 * The shared vectors and the fuzz, inside WebKit with an iPhone profile.
 *
 * The contract's condition for the 9-byte mux is interoperability and fuzz on both sides. The Bun
 * tests prove it against the same bytes, but "the same bytes in a JavaScript engine with no DOM" and
 * "the same bytes in the engine the phone runs" are different claims: the browser is where the
 * typed-array edge cases, the `DataView` endianness and any bundling change actually land.
 *
 * Each vector and each refusal is its own step, so a failure says which one, and the fuzz reports
 * its counts. The seeded generator is the same one the Bun test uses, so a failure here can be
 * reproduced there.
 */
import {
  decodeFrame,
  encodeFrame,
  FrameError,
  KIND,
  LIMITS,
} from "../../src/lib/remote/protocol";
import vectors from "../remote/frames-v1.json";

type Step = { name: string; ok: boolean; detail?: string; ms?: number };
const steps: Step[] = [];

function publish(done = false): void {
  (window as unknown as { __remoteResult: unknown }).__remoteResult = {
    done,
    ok: steps.every((entry) => entry.ok),
    steps,
    userAgent: navigator.userAgent,
    standalone:
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as unknown as { standalone?: boolean }).standalone === true,
  };
}

async function step(
  name: string,
  work: () => string | undefined,
): Promise<void> {
  const started = performance.now();
  try {
    const detail = work();
    steps.push({
      name,
      ok: true,
      ms: Math.round((performance.now() - started) * 100) / 100,
      ...(detail ? { detail } : {}),
    });
  } catch (error) {
    steps.push({
      name,
      ok: false,
      ms: Math.round((performance.now() - started) * 100) / 100,
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  publish();
}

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

/** xorshift32, the same generator as the Bun test. */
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

type Vector = {
  name: string;
  kind: string;
  stream: number;
  payload_hex: string;
  frame_hex: string;
};

for (const vector of (vectors as { frames: Vector[] }).frames) {
  await step(`vector ${vector.name} decodes`, () => {
    const frame = decodeFrame(bytes(vector.frame_hex));
    if (frame.kind !== KIND_NUMBER[vector.kind]) throw new Error("kind");
    if (frame.streamId !== vector.stream) throw new Error("stream");
    if (hex(frame.payload) !== vector.payload_hex) throw new Error("payload");
    return `${vector.frame_hex.length / 2} bytes`;
  });
  await step(`vector ${vector.name} encodes back`, () => {
    const encoded = encodeFrame(
      KIND_NUMBER[vector.kind],
      vector.stream,
      bytes(vector.payload_hex),
    );
    if (hex(encoded) !== vector.frame_hex) throw new Error("bytes differ");
    return "byte for byte";
  });
}

/** The eight refusals the Rust side enforces, each named. */
const refusals: { name: string; frame?: string; work?: () => unknown }[] = [
  { name: "stream 0 on a stream frame", frame: "020000000000000000" },
  {
    name: "payload above 1 MiB",
    work: () => encodeFrame(KIND.DATA, 1, new Uint8Array(LIMITS.FRAME + 1)),
  },
  { name: "WINDOW not four bytes", frame: "0500000001000000020001" },
  { name: "PING not eight bytes", frame: "06000000000000000401020304" },
  { name: "PING off stream 0", frame: "0600000001000000080102030405060708" },
  { name: "END with a payload", frame: "0300000001000000027b7d" },
  { name: "OPEN with no payload", frame: "010000000100000000" },
  { name: "unknown kind", frame: "090000000100000000" },
  { name: "truncated frame", frame: "0200000001000000056865" },
];

for (const refusal of refusals) {
  await step(`refusal: ${refusal.name}`, () => {
    try {
      if (refusal.frame) decodeFrame(bytes(refusal.frame));
      else refusal.work?.();
      throw new Error("accepted");
    } catch (error) {
      if (!(error instanceof FrameError)) throw error;
      return error.code;
    }
  });
}

await step("fuzz: 5000 random buffers, no other outcome", () => {
  const random = seeded(0x9e3779b9);
  for (let iteration = 0; iteration < 5000; iteration += 1) {
    const length = random() % 64;
    const buffer = new Uint8Array(length);
    for (let index = 0; index < length; index += 1)
      buffer[index] = random() % 256;
    try {
      const frame = decodeFrame(buffer);
      if (buffer.byteLength !== 9 + frame.payload.byteLength)
        throw new Error("length");
      if (frame.kind === KIND.PING || frame.kind === KIND.PONG) {
        if (frame.streamId !== 0 || frame.payload.byteLength !== 8)
          throw new Error("ping shape");
      }
      if (frame.kind === KIND.WINDOW && frame.payload.byteLength !== 4)
        throw new Error("window shape");
      if (frame.kind === KIND.END && frame.payload.byteLength !== 0)
        throw new Error("end shape");
    } catch (error) {
      if (!(error instanceof FrameError)) throw error;
    }
  }
  return "5000";
});

await step("fuzz: 5000 mutations of a valid frame", () => {
  const random = seeded(0xdead_beef);
  const base = encodeFrame(KIND.DATA, 7, new Uint8Array(32).fill(0x5a));
  let decoded = 0;
  let refused = 0;
  for (let iteration = 0; iteration < 5000; iteration += 1) {
    const mutated = base.slice();
    mutated[random() % mutated.byteLength] = random() % 256;
    try {
      const frame = decodeFrame(mutated);
      decoded += 1;
      if (mutated.byteLength !== 9 + frame.payload.byteLength)
        throw new Error("length");
    } catch (error) {
      refused += 1;
      if (!(error instanceof FrameError)) throw error;
    }
  }
  if (decoded === 0 || refused === 0) throw new Error(`${decoded}/${refused}`);
  return `${decoded} decoded, ${refused} refused`;
});

await step("fuzz: 2000 valid frames round-trip", () => {
  const random = seeded(0x1234_5678);
  const shapes = [
    { kind: KIND.OPEN, size: () => 1 + (random() % 512) },
    { kind: KIND.DATA, size: () => random() % 4096 },
    { kind: KIND.RESET, size: () => random() % 256 },
    { kind: KIND.WINDOW, size: () => 4 },
    { kind: KIND.END, size: () => 0 },
    { kind: KIND.PING, size: () => 8 },
    { kind: KIND.PONG, size: () => 8 },
  ];
  for (let iteration = 0; iteration < 2000; iteration += 1) {
    const shape = shapes[random() % shapes.length];
    const ping = shape.kind === KIND.PING || shape.kind === KIND.PONG;
    const streamId = ping ? 0 : 1 + (random() % 0xffff_fffe);
    const size = shape.size();
    const payload = new Uint8Array(size);
    for (let index = 0; index < size; index += 1)
      payload[index] = random() % 256;
    const encoded = encodeFrame(shape.kind, streamId, payload);
    const decoded = decodeFrame(encoded);
    if (
      decoded.kind !== shape.kind ||
      decoded.streamId !== streamId ||
      hex(decoded.payload) !== hex(payload)
    )
      throw new Error("round trip");
    if (
      hex(encodeFrame(decoded.kind, decoded.streamId, decoded.payload)) !==
      hex(encoded)
    )
      throw new Error("re-encode");
  }
  return "2000";
});

publish(true);
