/**
 * The attachment limits and classification rules, re-exported from the one place they are declared.
 *
 * `shared/` is where the server checks the same limits, so a change to a number or a rule changes
 * both sides at once. This file exists so the browser code keeps importing through `@/`, and so the
 * path to `shared/` is written down once rather than in every composer file that needs it.
 */
export {
  ACCEPTED_CODE_MIME,
  ACCEPTED_DOCUMENT_MIME,
  ACCEPTED_IMAGE_MIME,
  ACCEPTED_TEXT_MIME,
  ACCEPTED_TEXTUAL_MIME,
  type AttachmentKind,
  type AttachmentPart,
  type AttachmentSource,
  attachmentUrl,
  classifyAttachment,
  DOC_MIME,
  DOCX_MIME,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_DOCUMENT_BYTES,
  MAX_EXTRACTED_CHARACTERS,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
  maxBytesFor,
  mayBeTruncatedForModel,
  mediaTypeOf,
  namesNoFormat,
  PDF_MIME,
  PPT_MIME,
  PPTX_MIME,
  shouldClaimPaste,
  XLS_MIME,
  XLSX_MIME,
} from "@openbot/shared/attachments";
