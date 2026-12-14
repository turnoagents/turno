import type { EmailMessage, EmailSendResult, EmailTransport } from "./types";
import { EmailSendError } from "./types";

const RESEND_URL = "https://api.resend.com/emails";

/**
 * Resend over plain HTTP.
 *
 * No SDK: the request is one JSON body and one bearer token, and a dependency that only wraps
 * `fetch` is a supply-chain surface with nothing to show for it. The key is held in this closure and
 * appears in exactly one header; it is never put in a message, a URL, a log line or a stored row.
 */
export function createResendTransport(options: {
  apiKey: string;
  from: string;
  replyTo?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): EmailTransport {
  const fetcher = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  return {
    transport: "resend",
    configured: true,
    from: options.from,
    async send(message: EmailMessage): Promise<EmailSendResult> {
      let response: Response;
      try {
        response = await fetcher(RESEND_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: options.from,
            to: [message.to],
            subject: message.subject,
            text: message.text,
            html: message.html,
            ...(options.replyTo ? { reply_to: options.replyTo } : {}),
            ...(message.attachments && message.attachments.length > 0
              ? {
                  attachments: message.attachments.map((attachment) => ({
                    filename: attachment.filename,
                    content: attachment.content,
                    content_type: attachment.contentType,
                    content_id: attachment.contentId,
                  })),
                }
              : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw new EmailSendError(
          0,
          `Resend did not answer: ${error instanceof Error ? error.name : "unknown error"}`,
        );
      }

      const body = (await response.json().catch(() => null)) as {
        id?: unknown;
        message?: unknown;
        error?: unknown;
      } | null;
      if (!response.ok) {
        const detail =
          typeof body?.message === "string"
            ? body.message
            : typeof body?.error === "string"
              ? body.error
              : `HTTP ${response.status}`;
        throw new EmailSendError(
          response.status,
          `${detail} (HTTP ${response.status})`,
        );
      }
      return typeof body?.id === "string" ? { id: body.id } : {};
    },
  };
}
