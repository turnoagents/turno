import type { EmailAppPasswordService } from "./email-app-password/store";
import type { ListedTool, McpCallResult } from "./mcp";

export const listNeedsCredential = false;
export const listIsThisCode = true;

let activeService: EmailAppPasswordService | null = null;

export function useEmailAppPasswordService(
  service: EmailAppPasswordService | null,
): void {
  activeService = service;
}

const TOOLS: readonly ListedTool[] = Object.freeze([
  {
    name: "email_send",
    description:
      "Send a plain-text email through the user's connected IMAP/SMTP email account (app password). No attachments. Always requires approval before sending.",
    inputSchema: {
      type: "object",
      properties: {
        to: {
          type: "string",
          description:
            "Recipient email address (or comma-separated addresses).",
        },
        cc: {
          type: "string",
          description:
            "Optional CC email address (or comma-separated addresses).",
        },
        subject: {
          type: "string",
          description: "Subject line of the email.",
        },
        body: {
          type: "string",
          description: "Plain-text body of the email.",
        },
        inReplyTo: {
          type: "string",
          description:
            "Optional Message-ID of the email being replied to, for threading.",
        },
      },
      required: ["to", "subject", "body"],
    },
    effect: "write",
  },
  {
    name: "email_search",
    description:
      "Search emails in the user's connected IMAP mailbox by keyword, sender, or subject. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Free-text search query matching message text or headers.",
        },
        from: {
          type: "string",
          description: "Filter by sender email or name.",
        },
        subject: {
          type: "string",
          description: "Filter by text in the subject line.",
        },
        mailbox: {
          type: "string",
          description: "Mailbox folder to search. Defaults to INBOX.",
        },
        limit: {
          type: "number",
          description:
            "Maximum number of results to return (1-25, default 10).",
        },
      },
    },
    effect: "read",
  },
  {
    name: "email_read",
    description:
      "Read the full text of a single email by its IMAP UID from the user's connected mailbox. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        uid: {
          type: "number",
          description: "The IMAP UID of the email to read (from email_search).",
        },
        mailbox: {
          type: "string",
          description:
            "Mailbox folder containing the email. Defaults to INBOX.",
        },
      },
      required: ["uid"],
    },
    effect: "read",
  },
]);

type Connection = {
  url: string;
  token?: string;
  actorId?: string;
  botId?: string;
  threadId?: string;
};

export async function listTools(): Promise<ListedTool[]> {
  return TOOLS.map((tool) => ({ ...tool }));
}

function readString(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

const failure = (text: string): McpCallResult => ({
  text,
  isError: true,
  truncated: false,
});

const success = (text: string): McpCallResult => ({
  text,
  isError: false,
  truncated: false,
});

export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  if (!activeService) {
    return failure(
      "Email (app password) is not configured on this deployment.",
    );
  }
  const ownerUserId = connection.actorId?.trim();
  if (!ownerUserId) {
    return failure("Email (app password) requires a signed-in user.");
  }

  try {
    switch (toolName) {
      case "email_send": {
        const to = readString(args, "to");
        const subject = readString(args, "subject");
        const body = typeof args.body === "string" ? args.body : "";
        const cc = readString(args, "cc");
        const inReplyTo = readString(args, "inReplyTo");
        if (!to || !subject || !body.trim()) {
          return failure(
            "email_send requires non-empty to, subject, and body.",
          );
        }
        const sent = await activeService.send(ownerUserId, {
          to,
          subject,
          body,
          ...(cc ? { cc } : {}),
          ...(inReplyTo ? { inReplyTo } : {}),
        });
        const sentNote = sent.savedToSent
          ? "Saved to Sent folder."
          : "Sent (could not copy to Sent folder).";
        return success(
          `Email sent to ${to} with subject "${subject}". Message-ID: ${sent.messageId || "unknown"}. ${sentNote}`,
        );
      }
      case "email_search": {
        const query = readString(args, "query");
        const from = readString(args, "from");
        const subject = readString(args, "subject");
        const mailbox = readString(args, "mailbox");
        const limit =
          typeof args.limit === "number" && Number.isFinite(args.limit)
            ? args.limit
            : undefined;
        const result = await activeService.search(ownerUserId, {
          ...(query ? { query } : {}),
          ...(from ? { from } : {}),
          ...(subject ? { subject } : {}),
          ...(mailbox ? { mailbox } : {}),
          ...(limit !== undefined ? { limit } : {}),
        });
        return success(result.text);
      }
      case "email_read": {
        const uid =
          typeof args.uid === "number"
            ? args.uid
            : typeof args.uid === "string" && /^\d+$/.test(args.uid.trim())
              ? Number(args.uid.trim())
              : NaN;
        if (!Number.isInteger(uid) || uid <= 0) {
          return failure("email_read requires a positive integer uid.");
        }
        const mailbox = readString(args, "mailbox");
        const result = await activeService.read(ownerUserId, {
          uid,
          ...(mailbox ? { mailbox } : {}),
        });
        return success(result.text);
      }
      default:
        return failure(`Unknown email tool: ${toolName}.`);
    }
  } catch (err) {
    return failure(
      err instanceof Error ? err.message : "Email operation failed.",
    );
  }
}
