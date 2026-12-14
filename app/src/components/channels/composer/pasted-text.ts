import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_FILE_BYTES,
  mayBeTruncatedForModel,
} from "@/lib/channels/attachments";
import type { Attachment } from "@/lib/turno-chat";

/**
 * A LONG PASTE BECOMES AN ATTACHMENT ON THE COMPOSER (#3234).
 *
 * Pasting a log or document turns it into a "Pasted text.txt" file on the strip, screened,
 * counted, uploaded, removed, and sent like any other file. Pressing the tile puts the text back
 * in the message box to edit.
 */
const PASTE_ATTACH_CHARACTERS = 4_000;

/** What a paste's file is called on the strip and in the sent message: "Pasted text", numbered after the first. */
function pastedTextName(index: number): string {
  return index <= 1 ? "Pasted text.txt" : `Pasted text ${index}.txt`;
}

const PASTED_TEXT_NAME = /^Pasted text(?: \d+)?\.txt$/;

/**
 * Whether a paste of `text` becomes an attachment instead of being typed.
 */
export function attachesPaste(input: {
  text: string;
  canAttach: boolean;
  /** Files on the strip and in the queue, which the per-message cap counts. */
  alreadyStaged: number;
  /** Max file size in bytes (defaults to MAX_FILE_BYTES). */
  maxFileBytes?: number;
  /** This deployment's Bots read the whole of a large text file. */
  readsWhole: boolean;
}): boolean {
  const { text } = input;
  if (!input.canAttach || text.length < PASTE_ATTACH_CHARACTERS) return false;
  // Whitespace alone is nothing to attach.
  if (text.trim().length === 0) return false;
  if (input.alreadyStaged >= MAX_ATTACHMENTS_PER_MESSAGE) return false;
  const bytes = new TextEncoder().encode(text).byteLength;
  const ceiling = input.maxFileBytes ?? MAX_FILE_BYTES;
  if (bytes > ceiling) return false;
  if (!input.readsWhole && mayBeTruncatedForModel(bytes)) return false;
  return true;
}

/** The text of a paste, as the file the strip and the Bot get. */
export function pastedTextFile(text: string, index: number): File {
  const file = new File([text], pastedTextName(index), {
    type: "text/plain",
  });
  pastedTexts.set(file, text);
  return file;
}

const pastedTexts = new WeakMap<File, string>();

/** The paste a file was made from, if it was made from one in this tab. */
export function pastedTextOfFile(file: File): string | undefined {
  return pastedTexts.get(file);
}

/** `copy` is `file` made again (its type cut to the media type), so it keeps the paste's words. */
export function keepPastedText(file: File, copy: File): File {
  const text = pastedTexts.get(file);
  if (text !== undefined) pastedTexts.set(copy, text);
  return copy;
}

function namedAsPaste(attachment: Attachment): boolean {
  return PASTED_TEXT_NAME.test(attachment.filename ?? "");
}

/** How many pastes are on the strip, so the next is numbered after them. */
export function pastesOn(attachments: readonly Attachment[]): number {
  return attachments.filter(namedAsPaste).length;
}

function wordsOf(attachment: Attachment): string | File | undefined {
  const metadata = attachment.metadata as
    | { pastedText?: unknown; heldFile?: unknown }
    | undefined;
  if (typeof metadata?.pastedText === "string") return metadata.pastedText;
  if (metadata?.heldFile instanceof File) return metadata.heldFile;
  return undefined;
}

/** Whether an attachment on the strip is a paste whose words this box can put back. */
export function isPastedText(attachment: Attachment): boolean {
  return namedAsPaste(attachment) && wordsOf(attachment) !== undefined;
}

/** The words of a paste on the strip, to put back in the box. */
export async function readPastedText(
  attachment: Attachment,
): Promise<string | undefined> {
  const words = wordsOf(attachment);
  if (words === undefined || typeof words === "string") return words;
  return pastedTextOfFile(words) ?? (await words.text());
}
