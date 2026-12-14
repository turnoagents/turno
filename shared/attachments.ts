/**
 * What may be attached to a message, and how much of it.
 *
 * One declaration read from both sides, the same as `routine-firing.ts`: the composer refuses a
 * file before uploading it and the server refuses it again on arrival, and those two refusals have
 * to agree. A limit written twice is a limit that drifts, and the drift shows up as a file the
 * composer accepted and the server threw away with no explanation.
 */

export const MAX_ATTACHMENTS_PER_MESSAGE = 8;

/**
 * O maior arquivo que um armazenamento de objetos aceita, em bytes: 100 MB.
 *
 * É um teto de ARMAZENAMENTO, não de contexto. Quando um anexo passa desse tamanho, ele é recusado
 * na entrada; quando passa do que o modelo aceita, ele continua guardado e o turno decide o que
 * fazer com ele. Os limites sem armazenamento de objetos (`MAX_IMAGE_BYTES`, `MAX_PDF_BYTES` e
 * `MAX_DOCUMENT_BYTES`) continuam valendo, porque ali os bytes moram no Postgres e no corpo de uma
 * requisição.
 *
 * O mesmo número do upstream MIT (CopilotKit/OpenBot v1.1.1), escolhido porque é o teto que o
 * armazenamento de objetos deles publica e porque cabe com folga no limite de uma parte de
 * requisição dos provedores. Ver `THIRD_PARTY_NOTICES.md`.
 */
export const MAX_OBJECT_BYTES = 100 * 1024 * 1024;

/**
 * A hard ceiling, not a downscaling threshold: nothing in this path resizes
 * or re-encodes an image, so a file under this limit is stored and sent
 * whole. `resolvePart` (`server/src/channels/attachment-parts.ts`) then
 * base64-encodes those bytes into a single content part, which runs about
 * 4/3 the byte size — a file at this ceiling becomes a part of roughly
 * 10.7 MB.
 *
 * This deployment only ever targets `openai` (`tenant-package.ts` refuses
 * to load a package whose `model.provider` is anything else), and OpenAI's
 * vision input limit is 20 MB per image. 8 MB was chosen, not the 15 MB
 * that would sit exactly at that line, because it is the encoded form that
 * has to fit under the provider's number, not the stored one, and because
 * it is not certain from that number alone which side of the encoding it
 * was measured on — so this sits at roughly half of it either way.
 *
 * Downscaling is deliberately not built yet: a file over this ceiling is
 * refused at pick time rather than shrunk, and building the shrink step is
 * a known follow-up, not something this constant can stand in for.
 */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * How large a PDF may be UPLOADED, and why it is larger than everything else.
 *
 * A PDF reaches the provider AS A FILE, not as text: `resolvePart` base64-encodes it into one
 * content part, which runs about 4/3 the stored size. 20 MB becomes roughly 26.7 MB on the wire,
 * which still fits under the 32 MB request ceiling both OpenAI and Anthropic document their file
 * input against. Raising this to the provider's own number would leave no room for the
 * conversation, the system prompt or the tools that travel in the same request.
 *
 * This is a hard refusal, like `MAX_IMAGE_BYTES`: nothing downscales a PDF on this path.
 */
export const MAX_PDF_BYTES = 20 * 1024 * 1024;

/**
 * How large any OTHER document, spreadsheet, presentation, code or text file may be UPLOADED.
 *
 * Not how much of it the model reads. Documents are converted to text (docx, xlsx, pptx and the
 * legacy formats) or read as text (CSV and code), and `MAX_EXTRACTED_CHARACTERS` below decides how
 * much of that text reaches the model. The two numbers are deliberately far apart:
 *
 *   - this one bounds what is UPLOADED, STORED and SERVED — bandwidth, disk, and the size of the
 *     response `/api/attachments/:id` has to produce;
 *   - `MAX_EXTRACTED_CHARACTERS` bounds what one attachment may spend of a shared CONTEXT WINDOW,
 *     which is a budget split with the conversation and with up to seven other attachments.
 *
 * A 10 MB spreadsheet can hold a lot of rows; the model reads the first 120,000 characters of what
 * the extractor produces and the part says it was cut. That is a partial read of a file the app
 * can do something useful with, rather than refusing it outright.
 *
 * It used to be 1 MB, which was right when the only text a person could attach was a note. It is
 * not right for the code and CSV files this now accepts: a data export is routinely several
 * megabytes, and refusing it at pick time would trade a partial answer for no answer at all.
 */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

/** The name the text surface already imports; it is the same ceiling as {@link MAX_DOCUMENT_BYTES}. */
export const MAX_FILE_BYTES = MAX_DOCUMENT_BYTES;

/**
 * How much extracted text may reach the model from one file.
 *
 * The real limit on a text attachment is tokens, not bytes: a one-megabyte file is a few hundred
 * thousand tokens and would fill the window on its own. 120,000 characters is roughly 30,000
 * tokens, which every model this deployment targets can hold alongside a conversation. Text past
 * this point is cut and the part says so, rather than being silently dropped.
 *
 * THE PART SAYS SO TO THE MODEL. NOBODY SAYS SO TO THE PERSON WHO ATTACHED THE FILE.
 *
 * `extractDocumentText` (`server/src/channels/attachment-parts.ts`) appends
 * `[attachment truncated at 120000 characters]` to what it sends, so the model is never left
 * answering questions about a file it read only part of without knowing. That is half the promise.
 * The other half is not kept: this ceiling is 120,000 while `MAX_DOCUMENT_BYTES` above is
 * 10,485,760, so a 10 MB CSV is accepted at pick time, uploaded whole, shown as a `10MB` tile — and
 * then read by the model as roughly its first 1.1%, with nothing anywhere in the UI saying so.
 * Somebody who asks "how many rows have status=failed" gets a confident answer about the part that
 * fit.
 *
 * That is a real gap and it is recorded rather than fixed here, because the fix is a composer
 * change and this file is only where the number lives. What the composer needs is already exported:
 * a file whose SIZE IN BYTES exceeds this constant may be truncated, and one at or under it cannot
 * be. That direction is exact rather than approximate — UTF-8 spends at least one byte per code
 * point, so a file of N bytes can never decode to more than N characters — which makes
 * `file.size > MAX_EXTRACTED_CHARACTERS` a warning that never fires on a file that will arrive
 * whole. It is deliberately a "may", since the same byte count is fewer characters in any script
 * that costs more than a byte each.
 */
export const MAX_EXTRACTED_CHARACTERS = 120_000;

/**
 * Whether a file of this many BYTES may reach the model truncated.
 *
 * Exact in the safe direction: UTF-8 decodes N bytes to at most N characters,
 * so `size <= MAX_EXTRACTED_CHARACTERS` cannot be cut, and `size > ...` may be
 * (fewer characters for multi-byte scripts, hence "may"). Callers show a
 * warning, never a refusal — the server still accepts and reads the prefix.
 */
export function mayBeTruncatedForModel(sizeBytes: number): boolean {
  return sizeBytes > MAX_EXTRACTED_CHARACTERS;
}

/**
 * `image/svg+xml` is deliberately absent.
 *
 * An SVG is an image and can also carry script. Served inline from this app's own origin, one
 * pasted into a channel is stored XSS against everybody in it. Nobody pastes an SVG expecting a
 * model to read it, so it is refused at the door rather than sanitised.
 */
export const ACCEPTED_IMAGE_MIME = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

export const ACCEPTED_TEXT_MIME = [
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
] as const;

/**
 * The document formats this conversation accepts, other than CSV (which is text).
 *
 * THE OOXML AND THE LEGACY NAME FOR EACH FAMILY ARE BOTH HERE. A `.docx` is a zip and a `.doc` is
 * an OLE compound file; the browser names them differently and the server earns the answer from
 * the bytes either way (`sniffMimeType`). Accepting only the modern half would turn away the file
 * somebody's accountant actually sent.
 *
 * `application/pdf` is in this list but has its own kind, because it travels to the model as a
 * FILE rather than as extracted text.
 */
export const ACCEPTED_DOCUMENT_MIME = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
] as const;

/** The names the sniff, the extractor and the tests all have to spell the same way. */
export const PDF_MIME = "application/pdf";
export const DOC_MIME = "application/msword";
export const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const XLS_MIME = "application/vnd.ms-excel";
export const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const PPT_MIME = "application/vnd.ms-powerpoint";
export const PPTX_MIME =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";
/** This app's own marker for an Office file whose bytes are encrypted, not a browser-sent type. */
export const ENCRYPTED_OFFICE_MIME = "application/x-office-encrypted";

/**
 * Source and configuration files, which are text with a more specific name.
 *
 * A browser names a `.py`, `.ts` or `.yaml` file inconsistently: sometimes `text/plain`, sometimes
 * one of these, and often nothing at all. The absent and `text/plain` cases already land in
 * `ACCEPTED_TEXT_MIME`; this list covers the specific names, so a `.js` claiming
 * `text/javascript` is not refused by the composer while the server reads it as text.
 *
 * Nothing here is executed or rendered. Every one of them is stored with the name the server
 * sniffed, served as a download, and read as UTF-8 text by the model.
 */
export const ACCEPTED_CODE_MIME = [
  "application/javascript",
  "application/sql",
  "application/toml",
  "application/typescript",
  "application/x-sh",
  "application/x-yaml",
  "application/yaml",
  "application/xml",
  "text/css",
  "text/javascript",
  "text/jsx",
  "text/tsx",
  "text/typescript",
  "text/x-c",
  "text/x-c++",
  "text/x-csharp",
  "text/x-go",
  "text/x-java",
  "text/x-kotlin",
  "text/x-python",
  "text/x-ruby",
  "text/x-rust",
  "text/x-sh",
  "text/x-sql",
  "text/x-swift",
  "text/x-toml",
  "text/xml",
  "text/yaml",
  // Chrome names a `.ts` file `video/mp2t` (MPEG transport stream), because the extension is shared
  // with that container. The bytes still decide: a real transport stream is binary and fails the
  // UTF-8 corroboration, while a TypeScript source file is text and is accepted as such.
  "video/mp2t",
] as const;

/** Every media type that is read as text: the plain-text names plus the code names. */
export const ACCEPTED_TEXTUAL_MIME = [
  ...ACCEPTED_TEXT_MIME,
  ...ACCEPTED_CODE_MIME,
] as const;

/**
 * THE MEDIA TYPE ON ITS OWN: LOWER CASE, PARAMETERS GONE — AND THE ONLY FORM ANYTHING HERE COMPARES.
 *
 * A `File`'s type is whatever produced it. Bun's constructor appends `;charset=utf-8` to
 * `text/plain` and `application/json`, and a browser does the same for some clipboard entries; RFC
 * 2045 makes the type case-insensitive besides, and while `new File(...)` ASCII-lower-cases what it
 * is given, a `File` this app never built — one off a drop or a clipboard — carries whatever its
 * source wrote. `sniffMimeType` already normalises the same two ways before handing its answer to
 * `classifyAttachment`.
 *
 * Exported because the composer needs the identical normalisation for a different reason: the SDK's
 * own `accept` check is a case-sensitive `file.type === filter`, so anything handed to it has to
 * have been through here first or the two gates disagree about the same file.
 */
export function mediaTypeOf(mimeType: string): string {
  return mimeType.toLowerCase().split(";")[0].trim();
}

/**
 * CLAIMS THAT NAME NO FORMAT AT ALL, AND THE ONE COPY OF THAT LIST.
 *
 * A browser sends one of these for a file it has no mapping for — a `.txt` dragged out of an
 * editor, anything with an unfamiliar extension. Both sides have to treat them the same way and for
 * a while did not: `sniffMimeType` discards such a claim and reads the bytes, so the server accepts
 * the text file behind it, while the composer screened the claim alone and refused the same file at
 * pick time. That is the drift the note at the top of this file exists to prevent, so the list lives
 * here and `attachment-mime.ts` reads it from here rather than keeping its own.
 *
 * A blank claim, and anything not shaped like a MIME type, names nothing by the same reasoning.
 */
const MIME_NAMES_NOTHING: ReadonlySet<string> = new Set([
  "application/octet-stream",
  "binary/octet-stream",
  "application/unknown",
  "application/force-download",
]);

export function namesNoFormat(mimeType: string): boolean {
  const mediaType = mediaTypeOf(mimeType);
  return !mediaType.includes("/") || MIME_NAMES_NOTHING.has(mediaType);
}

export type AttachmentKind =
  | "image"
  | "text"
  | "pdf"
  | "document"
  | "password-protected"
  | "unsupported-image"
  | "unsupported";

/**
 * `unsupported-image` is a separate answer from `unsupported` so the refusal can name the real
 * problem. "That is not a supported image type" tells somebody with a HEIC photo what to do;
 * "unsupported file" leaves them guessing whether images work at all.
 *
 * THE MIME TYPE AND NOTHING ELSE, WHICH IS WHY THE FILENAME IS NO LONGER ASKED FOR. This took
 * `{ name, mimeType }` and read only the second, and the dead argument was not merely untidy: it
 * read as a promise that a file called `notes.txt` would be given the benefit of the doubt, which
 * is exactly the doubt the composer's callers had. It must not be kept, either. The server calls
 * this with the type `sniffMimeType` earned from the BYTES, and letting an extension override that
 * answer is how a binary blob named `.txt` — or an empty file, which sniffs to
 * `application/octet-stream` on purpose — would be stored and served from this origin as text.
 * Where a name does deserve the benefit of the doubt the door is `namesNoFormat`, and it is the
 * client's alone: it is asked of a claim nobody has corroborated yet, not of an answer the bytes
 * have already given.
 */
export function classifyAttachment(mimeType: string): AttachmentKind {
  // The media type is what decides here — see `mediaTypeOf`. Without this the composer refused a
  // file the server then accepted, which is the drift the note at the top of this file exists to
  // prevent.
  const mediaType = mediaTypeOf(mimeType);
  if ((ACCEPTED_IMAGE_MIME as readonly string[]).includes(mediaType)) {
    return "image";
  }
  if (mediaType.startsWith("image/")) return "unsupported-image";
  /*
   * The encrypted-Office marker is not a format a browser sends. It is this app's own answer from
   * `sniffMimeType`, which finds a CFB container whose streams are `EncryptionInfo` and
   * `EncryptedPackage` instead of a document. Classifying it separately is what lets the upload
   * route refuse it with "remove the password" rather than "unsupported file".
   */
  if (mediaType === "application/x-office-encrypted") {
    return "password-protected";
  }
  if (mediaType === "application/pdf") return "pdf";
  if ((ACCEPTED_DOCUMENT_MIME as readonly string[]).includes(mediaType)) {
    return "document";
  }
  if ((ACCEPTED_TEXTUAL_MIME as readonly string[]).includes(mediaType)) {
    return "text";
  }
  return "unsupported";
}

/**
 * The upload ceiling for one kind, or null when the kind is refused before a size is asked about.
 *
 * ONE FUNCTION BECAUSE THE COMPOSER AND THE SERVER MUST AGREE. The composer screens a file before
 * uploading and the server screens it again on arrival; two switches over the same kinds drift the
 * moment a kind is added to one and not the other. `MAX_PDF_BYTES` is the only number that differs
 * from its neighbours, and the reason is written beside it.
 */
export function maxBytesFor(
  kind: AttachmentKind,
  options: {
    /**
     * Quando a instalação guarda os bytes num armazenamento de objetos, o teto de entrada é o do
     * objeto (100 MB) para todo tipo que o produto aceita. Sem ele, os limites por tipo continuam
     * sendo os de sempre: o `bytea` do Postgres e o corpo da requisição são o gargalo.
     */
    objectStore?: boolean;
  } = {},
): number | null {
  if (options.objectStore) {
    switch (kind) {
      case "image":
      case "pdf":
      case "text":
      case "document":
        return MAX_OBJECT_BYTES;
      default:
        return null;
    }
  }
  switch (kind) {
    case "image":
      return MAX_IMAGE_BYTES;
    case "pdf":
      return MAX_PDF_BYTES;
    case "text":
    case "document":
      return MAX_DOCUMENT_BYTES;
    default:
      return null;
  }
}

/**
 * Whether a paste is an attachment or an ordinary text paste.
 *
 * Text wins whenever the clipboard carries any. A file is ours only when there is no text to
 * prefer.
 *
 * This is the one rule here that is NOT T3 Code's. Theirs claims an image even when text came with
 * it, on the reasoning that an image is unambiguously what was meant. It is not: copying a cell
 * from a spreadsheet, or a block from a word processor, puts an `image/png` rendering of the
 * selection on the clipboard ALONGSIDE the text. Under "an image always wins" that paste attached a
 * screenshot of the cell and typed nothing — verified in Chrome against the real app, not
 * theorised.
 *
 * A screenshot carries no text at all, so the case this rule exists for is untouched.
 *
 * DECLINING A PASTE IS NOT THE SAME AS THE TEXT BEING TYPED, AND FOR SOME SOURCES IT IS NOT WHAT
 * HAPPENS. This function only says "not ours". What the paste then does is PromptArea's rule, and
 * that rule is: if the clipboard carries an image AND the `text/html` is Microsoft Office markup —
 * it looks for `urn:schemas-microsoft-com:office`, a `ProgId` name, a `Mso` class, or an `mso-*`
 * property — the text is inserted and the image ignored. Anything else with an image on the
 * clipboard calls `onImagePaste` and RETURNS, having already called `preventDefault` and inserted
 * nothing.
 *
 * So the two halves of the spreadsheet case land differently, and it is worth being exact about
 * which is which:
 *
 *   - Word and Excel put Office markup in the `text/html`. Their text is typed. Handled.
 *   - Google Sheets, Numbers, and every other source that behaves like Office without being it,
 *     take the second branch. Their IMAGE is attached and THEIR TEXT IS NOT TYPED — the same
 *     outcome "an image always wins" gave, arrived at by a different route.
 *
 * That second bullet is a known defect and is being kept for now rather than fixed, so this comment
 * says so instead of implying the spreadsheet case is covered. Fixing it means teaching this rule
 * or PromptArea's the difference between an image that IS the selection and an image that merely
 * accompanies it, which no clipboard flag reports.
 *
 * The other trade-off, stated because it is also real: copying an image from a web page can put the
 * image's URL in `text/plain`, and that pastes the URL rather than attaching the image. Drag or the
 * `+` button still attach it, and a URL landing in the box is visible and undoable — where a
 * swallowed paste is neither.
 */
export function shouldClaimPaste(input: {
  kinds: readonly AttachmentKind[];
  plainText: string;
  /** The names of the files on the clipboard, in the order of `kinds`. */
  names?: readonly string[];
}): boolean {
  if (input.kinds.length === 0) return false;
  const text = input.plainText.trim();
  if (text.length === 0) return true;
  if (input.names && textIsOnlyFileNames(text, input.names)) return true;
  return (
    /^https?:\/\/\S+$/.test(text) &&
    input.kinds.every(
      (kind) => kind === "image" || kind === "unsupported-image",
    )
  );
}

/**
 * Whether every line of a clipboard's text names one of the files that came with it: the name
 * itself, a path ending in it (`/Users/sam/q3.pdf`, `C:\Users\sam\q3.pdf`), or a `file://` URL.
 */
function textIsOnlyFileNames(text: string, names: readonly string[]): boolean {
  const wanted = new Set(names.filter((name) => name.length > 0));
  if (wanted.size === 0) return false;
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.every((line) => {
    let path = line;
    if (/^file:\/\//i.test(path)) {
      try {
        path = decodeURIComponent(new URL(path).pathname);
      } catch {
        return false;
      }
    }
    const base = path.split(/[\\/]/).pop() ?? "";
    return wanted.has(base);
  });
}

/**
 * What a sent message carries instead of the bytes.
 *
 * This is an AG-UI `image`/`document` part with a URL source, NOT a part type of our own. AG-UI has
 * no reference member: `RunAgentInputSchema.parse` rejects `{type:"attachment"}` outright and the
 * runtime answers 400, verified against the installed 0.0.59 schema. The union is
 * `text | image | audio | video | document | binary`, and a source is `{type:"data"|"url"}` — there
 * is no `base64` literal and no `media_type` key anywhere.
 *
 * The URL is relative and is never fetched by a provider. `copilot.ts` swaps the source for
 * `{type:"data", value:<base64>}` as the run is built, which is what keeps the bytes out of the
 * stored thread while still putting the image in front of the model. `metadata` carries the id
 * because it is `z.unknown().optional()` and survives the parse; a sibling key would be silently
 * stripped.
 */
export type AttachmentSource =
  | { type: "data"; value: string; mimeType: string }
  | { type: "url"; value: string; mimeType?: string };

export type AttachmentPart = {
  type: "image" | "document";
  source: AttachmentSource;
  metadata?: { attachmentId: string; filename?: string };
};

/** The relative URL form stored in a sent message. Resolved server-side, never by a provider. */
export function attachmentUrl(attachmentId: string): string {
  return `/api/attachments/${attachmentId}`;
}
