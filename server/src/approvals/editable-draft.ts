import { createHash } from "node:crypto";
import type { ApprovalAction, ApprovalDraftEdit } from "./types";

export type EditableDraftKind = "email" | "message";

export type EditableDraftSpec = {
  kind: EditableDraftKind;
  toolName: string;
  bodyKey: string;
  subjectKey?: string;
  recipient: string;
  maxBodyChars: number;
  maxSubjectChars?: number;
};

type ToolDraftRule = {
  kind: EditableDraftKind;
  bodyKeys: readonly string[];
  subjectKeys?: readonly string[];
  recipientKeys: readonly string[];
  maxBodyChars: number;
  maxSubjectChars?: number;
};

const EMAIL_MAX_BODY_CHARS = 100_000;
const EMAIL_MAX_SUBJECT_CHARS = 998;

/**
 * Explicit allowlist of email and message sending tools whose text may be edited
 * by the person on the approval card before sending (#800).
 *
 * Unknown tools, HTML bodies, and inline base64/MIME attachments are refused so
 * editing never silently corrupts structured payloads or touches routing fields.
 */
const EDITABLE_TOOL_ALLOWLIST: Readonly<Record<string, ToolDraftRule>> = {
  // Email tools
  gmail_send_email: {
    kind: "email",
    bodyKeys: ["body", "message", "text"],
    subjectKeys: ["subject"],
    recipientKeys: ["recipient_email", "to"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  send_email: {
    kind: "email",
    bodyKeys: ["body", "message", "text"],
    subjectKeys: ["subject"],
    recipientKeys: ["recipient_email", "to"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  "gmail.sendemail": {
    kind: "email",
    bodyKeys: ["body", "message", "text"],
    subjectKeys: ["subject"],
    recipientKeys: ["recipient_email", "to"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  gmail_reply_to_thread: {
    kind: "email",
    bodyKeys: ["message_body", "body", "message", "text"],
    subjectKeys: ["subject"],
    recipientKeys: ["recipient_email", "to", "thread_id"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  reply_to_email: {
    kind: "email",
    bodyKeys: ["message_body", "body", "message", "text"],
    subjectKeys: ["subject"],
    recipientKeys: ["recipient_email", "to", "thread_id"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  "gmail.replytoemail": {
    kind: "email",
    bodyKeys: ["message_body", "body", "message", "text"],
    subjectKeys: ["subject"],
    recipientKeys: ["recipient_email", "to", "thread_id"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  outlook_send_email: {
    kind: "email",
    bodyKeys: ["body", "content", "message", "text"],
    subjectKeys: ["subject"],
    recipientKeys: ["to_email", "to", "recipient_email"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  outlook_send_mail: {
    kind: "email",
    bodyKeys: ["body", "content", "message", "text"],
    subjectKeys: ["subject"],
    recipientKeys: ["to_email", "to", "recipient_email"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  outlook_reply_email: {
    kind: "email",
    bodyKeys: ["body", "content", "message", "text"],
    subjectKeys: ["subject"],
    recipientKeys: ["to_email", "to", "recipient_email", "message_id"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  microsoft_outlook_send_email: {
    kind: "email",
    bodyKeys: ["body", "content", "message", "text"],
    subjectKeys: ["subject"],
    recipientKeys: ["to_email", "to", "recipient_email"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  agentmail_send_message: {
    kind: "email",
    bodyKeys: ["body", "text", "message"],
    subjectKeys: ["subject"],
    recipientKeys: ["to", "recipient_email"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  fastmail_send_email: {
    kind: "email",
    bodyKeys: ["body", "text", "message"],
    subjectKeys: ["subject"],
    recipientKeys: ["to", "recipient_email"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  superhuman_send_email: {
    kind: "email",
    bodyKeys: ["body", "text", "message"],
    subjectKeys: ["subject"],
    recipientKeys: ["to", "recipient_email"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },
  email_send: {
    kind: "email",
    bodyKeys: ["body"],
    subjectKeys: ["subject"],
    recipientKeys: ["to"],
    maxBodyChars: EMAIL_MAX_BODY_CHARS,
    maxSubjectChars: EMAIL_MAX_SUBJECT_CHARS,
  },

  // Message tools
  slack_send_message: {
    kind: "message",
    bodyKeys: ["text", "markdown_text", "message"],
    recipientKeys: ["channel", "channel_id", "user_id"],
    maxBodyChars: 40_000,
  },
  slack_sends_a_message_to_a_slack_channel: {
    kind: "message",
    bodyKeys: ["text", "markdown_text", "message"],
    recipientKeys: ["channel", "channel_id", "user_id"],
    maxBodyChars: 40_000,
  },
  slack_post_message: {
    kind: "message",
    bodyKeys: ["text", "markdown_text", "message"],
    recipientKeys: ["channel", "channel_id", "user_id"],
    maxBodyChars: 40_000,
  },
  whatsapp_send_message: {
    kind: "message",
    bodyKeys: ["text", "body", "message"],
    recipientKeys: ["to", "phone_number", "recipient"],
    maxBodyChars: 4_096,
  },
  whatsapp_send_text_message: {
    kind: "message",
    bodyKeys: ["text", "body", "message"],
    recipientKeys: ["to", "phone_number", "recipient"],
    maxBodyChars: 4_096,
  },
  telegram_send_message: {
    kind: "message",
    bodyKeys: ["text", "message"],
    recipientKeys: ["chat_id", "to"],
    maxBodyChars: 4_096,
  },
  discord_send_message: {
    kind: "message",
    bodyKeys: ["content", "message", "text"],
    recipientKeys: ["channel_id", "to"],
    maxBodyChars: 2_000,
  },
  microsoft_teams_send_message: {
    kind: "message",
    bodyKeys: ["content", "body", "message", "text"],
    recipientKeys: ["chat_id", "channel_id", "to"],
    maxBodyChars: 28_000,
  },
  teams_send_message: {
    kind: "message",
    bodyKeys: ["content", "body", "message", "text"],
    recipientKeys: ["chat_id", "channel_id", "to"],
    maxBodyChars: 28_000,
  },
  microsoft_teams_chats_post_message: {
    kind: "message",
    bodyKeys: ["content", "body", "message", "text"],
    recipientKeys: ["chat_id", "channel_id", "to"],
    maxBodyChars: 28_000,
  },
};

/** Every field one of these tools may carry words in, rich formats included. */
const ALL_BODY_KEYS: ReadonlySet<string> = new Set([
  ...Object.values(EDITABLE_TOOL_ALLOWLIST).flatMap((rule) => rule.bodyKeys),
  "html_body",
  "body_html",
  "htmlBody",
  "blocks",
]);

const HTML_TAG_PATTERN =
  /<\/?(?:html|head|body|div|p|br|table|thead|tbody|tr|td|th|a|span|h[1-6]|ul|ol|li|script|style|img|blockquote|section|article|header|footer)\b[^>]*>/i;

const INLINE_ATTACHMENT_PATTERN =
  /data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,|content-disposition\s*:\s*attachment|content-transfer-encoding\s*:\s*base64/i;

const PRIVATE_VALUE_KEY_VALUE_PATTERN =
  /(?:password|token|secret|api[_-]?key)\s*[=:]\s*[^\s;]+/i;
const PRIVATE_VALUE_BEARER_PATTERN = /Bearer\s+\S+/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizedToolName(toolRef: string): string {
  const trimmed = toolRef.trim();
  const slash = trimmed.lastIndexOf("/");
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  return base.toLowerCase();
}

function isHtmlPayload(args: Record<string, unknown>, body: string): boolean {
  if (args.is_html === true || args.isHtml === true || args.html === true) {
    return true;
  }
  for (const key of ["content_type", "contentType", "body_type", "bodyType"]) {
    const val = args[key];
    if (typeof val === "string" && val.toLowerCase().includes("html")) {
      return true;
    }
  }
  return HTML_TAG_PATTERN.test(body);
}

function hasInlineAttachmentInText(text: string): boolean {
  return INLINE_ATTACHMENT_PATTERN.test(text);
}

function formatRecipient(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    return value
      .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
      .filter(Boolean)
      .join(", ");
  }
  return "";
}

export function hasPrivateDraftValue(text: string): boolean {
  return (
    PRIVATE_VALUE_KEY_VALUE_PATTERN.test(text) ||
    PRIVATE_VALUE_BEARER_PATTERN.test(text)
  );
}

export function detectEditableDraft(
  action: Pick<ApprovalAction, "toolRef" | "args">,
): EditableDraftSpec | null {
  const toolName = normalizedToolName(action.toolRef);
  const rule = EDITABLE_TOOL_ALLOWLIST[toolName];
  if (!rule) return null;
  if (!isPlainRecord(action.args)) return null;
  const args = action.args;

  const bodyKey = rule.bodyKeys.find((key) => typeof args[key] === "string");
  if (!bodyKey) return null;
  // A second text would go out as the agent wrote it, beside the one the person corrected.
  if (
    [...ALL_BODY_KEYS].some(
      (key) =>
        key !== bodyKey &&
        args[key] !== undefined &&
        args[key] !== null &&
        args[key] !== "" &&
        !rule.recipientKeys.includes(key),
    )
  )
    return null;
  const body = args[bodyKey] as string;

  if (isHtmlPayload(args, body) || hasInlineAttachmentInText(body)) {
    return null;
  }

  let subjectKey: string | undefined;
  if (rule.subjectKeys) {
    subjectKey =
      rule.subjectKeys.find((key) => typeof args[key] === "string") ??
      rule.subjectKeys[0];
    if (
      subjectKey &&
      args[subjectKey] !== undefined &&
      typeof args[subjectKey] !== "string"
    ) {
      return null;
    }
  }

  let recipient = "";
  for (const key of rule.recipientKeys) {
    const formatted = formatRecipient(args[key]);
    if (formatted) {
      recipient = formatted;
      break;
    }
  }

  return {
    kind: rule.kind,
    toolName,
    bodyKey,
    ...(subjectKey ? { subjectKey } : {}),
    recipient,
    maxBodyChars: rule.maxBodyChars,
    ...(rule.maxSubjectChars !== undefined
      ? { maxSubjectChars: rule.maxSubjectChars }
      : {}),
  };
}

export function extractEditableDraftFields(
  args: unknown,
  spec: EditableDraftSpec,
): { subject?: string; body: string } {
  const record = isPlainRecord(args) ? args : {};
  const body =
    typeof record[spec.bodyKey] === "string"
      ? (record[spec.bodyKey] as string)
      : "";
  const subject =
    spec.subjectKey && typeof record[spec.subjectKey] === "string"
      ? (record[spec.subjectKey] as string)
      : undefined;
  return {
    ...(spec.subjectKey ? { subject: subject ?? "" } : {}),
    body,
  };
}

export function validateEditedDraftContent(
  spec: EditableDraftSpec,
  edited: { subject?: string; body: string },
): { code: string; message: string } | null {
  if (edited.body.trim().length === 0) {
    return {
      code: "empty_body",
      message: "The edited message cannot be empty.",
    };
  }
  if (edited.body.length > spec.maxBodyChars) {
    return {
      code: "body_too_long",
      message: `The edited text exceeds the ${spec.maxBodyChars} character limit for this channel.`,
    };
  }
  if (HTML_TAG_PATTERN.test(edited.body)) {
    return {
      code: "html_not_supported",
      message: "HTML content cannot be sent through plain-text draft editing.",
    };
  }
  if (hasInlineAttachmentInText(edited.body)) {
    return {
      code: "inline_attachment_not_supported",
      message: "Inline attachments cannot be added through draft editing.",
    };
  }
  if (hasPrivateDraftValue(edited.body)) {
    return {
      code: "has_private_value",
      message: "The edited draft contains a private value and cannot be sent.",
    };
  }
  if (edited.subject !== undefined) {
    if (!spec.subjectKey) {
      return {
        code: "subject_not_supported",
        message: "This message type does not support editing a subject.",
      };
    }
    if (
      spec.maxSubjectChars !== undefined &&
      edited.subject.length > spec.maxSubjectChars
    ) {
      return {
        code: "subject_too_long",
        message: `The edited subject exceeds the ${spec.maxSubjectChars} character limit.`,
      };
    }
    if (hasPrivateDraftValue(edited.subject)) {
      return {
        code: "has_private_value",
        message:
          "The edited subject contains a private value and cannot be sent.",
      };
    }
  }
  return null;
}

export function patchEditableDraftArgs(
  originalArgs: unknown,
  spec: EditableDraftSpec,
  edited: { subject?: string; body: string },
): Record<string, unknown> {
  const base = isPlainRecord(originalArgs) ? { ...originalArgs } : {};
  base[spec.bodyKey] = edited.body;
  if (spec.subjectKey && edited.subject !== undefined) {
    base[spec.subjectKey] = edited.subject;
  }
  return base;
}

export function draftContentHash(input: {
  subject?: string;
  body: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        subject: input.subject ?? null,
        body: input.body,
      }),
    )
    .digest("hex");
}

export function formatDraftForLearning(input: {
  kind: EditableDraftKind;
  subject?: string;
  body: string;
}): string {
  if (input.kind === "email" && input.subject !== undefined) {
    return `Subject: ${input.subject}\n\n${input.body}`;
  }
  return input.body;
}

export function formatEditedDraftResult(
  resultContent: string,
  draftEdit: ApprovalDraftEdit,
): string {
  const parts: string[] = [
    resultContent,
    "",
    "Note: The user edited this draft before approving and sending it. The final text actually sent was:",
  ];
  if (draftEdit.kind === "email" && draftEdit.finalSubject !== undefined) {
    parts.push(`Subject: ${draftEdit.finalSubject}`);
  }
  parts.push(draftEdit.finalBody);
  return parts.join("\n");
}
