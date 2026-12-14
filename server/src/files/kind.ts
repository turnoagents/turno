import {
  AUDIO_EXTENSIONS,
  DOCUMENT_EXTENSIONS,
  extensionOf,
  type FilePreviewKind,
  HTML_EXTENSIONS,
  IMAGE_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  PRESENTATION_EXTENSIONS,
  SPREADSHEET_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from "@openbot/shared/delivered-file";
import { looksLikePdf, looksLikeZip } from "./preview";

/**
 * What kind of thing a delivered file is, for the card and the panel.
 *
 * THE BYTES GET THE FIRST WORD, THEN THE NAME. A file called `report.pdf` that is really a PNG would
 * show a broken PDF viewer for the rest of its life if the extension won; a PNG keeps being a PNG
 * whatever somebody named it. The extension decides only where the bytes genuinely cannot: a docx
 * and an xlsx are both zips, and `.md` and `.ts` are both text.
 *
 * This is the same judgement `buildPreview` makes, kept in one place so a card and the panel it
 * opens cannot disagree about what the person is looking at.
 */
export function kindOfDelivered(
  name: string,
  mimeType: string,
  bytes: Uint8Array,
): FilePreviewKind {
  if (looksLikePdf(bytes)) return "pdf";

  const mediaType = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (mediaType.startsWith("image/")) return "image";
  if (mediaType.startsWith("audio/")) return "audio";
  if (mediaType.startsWith("video/")) return "video";

  const extension = extensionOf(name);
  if (looksLikeZip(bytes)) {
    if (extension === "docx") return "document";
    if (extension === "xlsx") return "spreadsheet";
    if (extension === "pptx") return "presentation";
    // A zip nothing can render: a card with a name, a size and a download.
    return "none";
  }

  if (PRESENTATION_EXTENSIONS.has(extension)) return "presentation";
  if (SPREADSHEET_EXTENSIONS.has(extension)) return "spreadsheet";
  if (DOCUMENT_EXTENSIONS.has(extension)) return "document";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (HTML_EXTENSIONS.has(extension)) return "html";
  if (MARKDOWN_EXTENSIONS.has(extension)) return "markdown";
  /*
   * A text-backed name is only code when the bytes really are text. Without this, a file called
   * `notes.txt` that is really a JPEG would be announced as code and the panel would open on
   * mojibake instead of the download card. Same rule the preview applies, kept here because the
   * card is drawn from this answer before any preview exists.
   */
  if (mediaType === "text/plain" || mediaType === "application/json")
    return "code";
  if (isProbablyText(bytes)) return "code";
  return "none";
}

/**
 * The same judgement for a file the list only has a row for: a name and the stored media type, no
 * bytes.
 *
 * WHY A SECOND FUNCTION AND NOT A DEFAULT ARGUMENT. `kindOfDelivered` says the bytes get the first
 * word, and that stays true where bytes are at hand. The conversation's file list reads many rows at
 * once and must not pull every blob off the disk to draw an icon, so it asks the half of the question
 * the row can answer: the media type the server already vetted when the file landed, then the name.
 * A file whose bytes contradict its name is the one case the two can disagree about, and the panel
 * that opens it reads the preview's answer, not this one.
 */
export function kindOfStored(name: string, mimeType: string): FilePreviewKind {
  const mediaType = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (mediaType === "application/pdf") return "pdf";
  if (mediaType.startsWith("image/")) return "image";
  if (mediaType.startsWith("audio/")) return "audio";
  if (mediaType.startsWith("video/")) return "video";

  const extension = extensionOf(name);
  if (PRESENTATION_EXTENSIONS.has(extension)) return "presentation";
  if (SPREADSHEET_EXTENSIONS.has(extension)) return "spreadsheet";
  if (DOCUMENT_EXTENSIONS.has(extension)) return "document";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (HTML_EXTENSIONS.has(extension)) return "html";
  if (MARKDOWN_EXTENSIONS.has(extension)) return "markdown";
  if (mediaType === "text/plain" || mediaType === "application/json")
    return "code";
  return "none";
}

/** Whether these bytes decode as text, used only for a name that claims nothing. */
function isProbablyText(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 1024);
  if (head.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head);
    return true;
  } catch {
    return false;
  }
}
