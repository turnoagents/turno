/**
 * Bytes as text, the way the contract writes them: base64url, no padding.
 *
 * Every secret in the handshake - the pairing secret, the HMAC proof, the nonce, the device's own
 * signature - travels as this, and a padding character in a URL or a frame is a difference the other
 * side would have to forgive. It does not, so there is one implementation here.
 */

/**
 * Bytes as the platform's APIs want them.
 *
 * `TextEncoder` and `atob` hand back `Uint8Array<ArrayBufferLike>`, while WebCrypto wants a view over
 * an `ArrayBuffer`. They are the same bytes; the type is what differs, so it is narrowed once here
 * rather than cast at every call site.
 */
export type Bytes = Uint8Array<ArrayBuffer>;

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function fromBase64Url(text: string): Bytes {
  const normalised = text.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalised.padEnd(
    normalised.length + ((4 - (normalised.length % 4)) % 4),
    "=",
  );
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1)
    bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** The same string, as UTF-8 bytes: what every HMAC and signature in the handshake signs. */
export function utf8(text: string): Bytes {
  return new TextEncoder().encode(text) as Bytes;
}

/** Random bytes, from the platform's own generator. */
export function randomBytes(length: number): Bytes {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

/** The parts of a handshake sentence joined with `|`, which is the contract's separator. */
export function joined(...parts: string[]): Bytes {
  return utf8(parts.join("|"));
}
