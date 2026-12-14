import { classifyAttachment } from "@openbot/shared/attachments";
import { READ_ATTACHMENT_TOOL } from "@openbot/shared/read-attachment";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import type { StoredAttachment } from "./attachment-parts";
import { extractAttachmentText, extractPdfText } from "./document-text";

/**
 * How many characters one page of an attached file carries. Large enough that a Bot reads a
 * customer's 500 KB export in a handful of calls, small enough to leave room in a context window
 * for the rest of the turn.
 */
export const READ_ATTACHMENT_PAGE_CHARS = 50_000;

const schema = z.object({
  attachment_id: z
    .string()
    .min(1)
    .describe(
      "The id of the file attached to this conversation, from the note beside it.",
    ),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "The character to start at. Omit for the beginning; a page says where the next one starts.",
    ),
  max_chars: z
    .number()
    .int()
    .min(1_000)
    .max(200_000)
    .optional()
    .describe(
      `How many characters to return, at most ${READ_ATTACHMENT_PAGE_CHARS} unless a larger page is asked for.`,
    ),
});

/** The full text of an attached file, in the form the model can read. */
async function textOf(attachment: StoredAttachment): Promise<string> {
  const kind = classifyAttachment(attachment.mimeType);
  if (kind === "text") return attachment.bytes.toString("utf8");
  if (kind === "pdf") return extractPdfText(attachment.bytes);
  if (kind === "document")
    return extractAttachmentText(attachment.bytes, attachment.mimeType);
  throw new Error("This file is not a text document.");
}

/**
 * `read_attachment`: the rest of a large file attached to the conversation, page by page.
 *
 * A large text file reaches a Bot as its first 120,000 characters, because sending it whole can
 * exhaust the model's context on its own. Without a way to read the rest, a Bot asked about the end
 * of a customer's export answered from the beginning and presented it as the file. This tool reads
 * any attached text, PDF or Office document of the run's own conversation, from an offset, and says
 * where the next page starts.
 *
 * The conversation is the run's, never an argument: `load` is bound to the person and the thread, so
 * an id from another conversation is not found. A page is bounded here rather than by the model's
 * context, and the answer carries `total_length` so the Bot knows when it has seen the whole file.
 *
 * Ported from CopilotKit/OpenBot, #2876 (MIT); the public commit carries the name and the screen
 * side, and this server tool is our implementation of the same contract.
 */
export function readAttachmentTool(options: {
  threadId: string;
  load: (id: string, threadId: string) => Promise<StoredAttachment | null>;
}): GrantedTool {
  return {
    name: READ_ATTACHMENT_TOOL,
    ref: "openbot/read_attachment",
    description:
      "Read a page of a file attached to this conversation, past the part shown with the message. " +
      "Use the attachment_id from the note beside a cut file. The answer gives the text, the " +
      "offset, the next offset (null at the end) and the file's total length. Read every page you " +
      "need before answering from the file.",
    parameters: schema,
    audience: "customer",
    async execute(args: unknown): Promise<string> {
      const parsed = schema.parse(args ?? {});
      let attachment: StoredAttachment | null;
      try {
        attachment = await options.load(parsed.attachment_id, options.threadId);
      } catch {
        return "Refused. That file could not be read from this conversation.";
      }
      if (!attachment)
        return "Refused. This conversation has no attached file with that id.";

      let text: string;
      try {
        text = await textOf(attachment);
      } catch {
        return `Refused. "${attachment.name}" is not a text document this Bot can read.`;
      }

      const total = text.length;
      const start = Math.min(parsed.offset ?? 0, total);
      const page = text.slice(
        start,
        start + (parsed.max_chars ?? READ_ATTACHMENT_PAGE_CHARS),
      );
      const next = start + page.length < total ? start + page.length : null;
      return JSON.stringify({
        attachment_id: parsed.attachment_id,
        name: attachment.name,
        offset: start,
        text: page,
        next_offset: next,
        total_length: total,
      });
    },
  };
}
