import { extensionOf } from "@openbot/shared/delivered-file";
import { imageSignature, looksLikePdf, looksLikeZip } from "./preview";

/**
 * The media type of a file a Bot delivered, decided from its bytes first and its name second.
 *
 * THERE IS NO CLIENT CLAIM ON THIS PATH. An upload arrives with a `Content-Type` the browser set,
 * which `sniffMimeType` treats as a claim to corroborate. A file a Bot writes comes off a disk with
 * no claim at all, so the bytes are the only witness and the extension is a fallback for the cases
 * bytes cannot settle — a docx and an xlsx are both zips, and a `.ts` and a `.log` are both text.
 *
 * THE STORED TYPE IS WHAT THE DOWNLOAD ROUTE SERVES, so guessing generously here is a security
 * decision, not a convenience. Anything uncertain becomes `application/octet-stream`, which the
 * download route already sends as an attachment with `nosniff`; nothing is ever served inline from
 * a guess.
 */
export function mimeTypeOf(input: { name: string; bytes: Uint8Array }): string {
  const { name, bytes } = input;
  if (looksLikePdf(bytes)) return "application/pdf";

  const image = imageSignature(bytes);
  if (image) return image;

  const extension = extensionOf(name);
  if (looksLikeZip(bytes)) {
    // Both are zips; the extension is the only thing that tells an Office pair apart.
    if (extension === "docx")
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    if (extension === "xlsx")
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    return "application/zip";
  }

  if (bytes.length === 0) return "application/octet-stream";

  const byExtension = MIME_BY_EXTENSION[extension];
  if (byExtension) return byExtension;

  return isProbablyText(bytes) ? "text/plain" : "application/octet-stream";
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  avif: "image/avif",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  flac: "audio/flac",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/mp4",
  ogv: "video/ogg",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  html: "text/html",
  htm: "text/html",
  xml: "text/xml",
  yaml: "text/yaml",
  yml: "text/yaml",
  txt: "text/plain",
  log: "text/plain",
  ts: "text/plain",
  tsx: "text/plain",
  js: "text/plain",
  jsx: "text/plain",
  py: "text/plain",
  sh: "text/plain",
  sql: "text/plain",
  css: "text/plain",
  zip: "application/zip",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

function isProbablyText(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 4096);
  if (head.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head);
    return true;
  } catch {
    return false;
  }
}
