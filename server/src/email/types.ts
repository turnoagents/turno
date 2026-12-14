/** Every message this deployment sends. Kept as a closed set so a template cannot be missed. */
export type EmailTemplate =
  | "reset-password"
  | "verify-email"
  | "invitation"
  | "security-code"
  | "security-notice"
  | "waitlist-received"
  | "waitlist-alert";

/** A waitlist entry's language, when the form captured one. `undefined` keeps the bilingual email. */
export type EmailLocale = "pt-BR" | "en";

/** One message, fully rendered. The sender never builds copy. */
export type EmailAttachment = {
  filename: string;
  content: string;
  contentType: string;
  contentId: string;
};

export type EmailMessage = {
  to: string;
  template: EmailTemplate;
  subject: string;
  text: string;
  html: string;
  /** Inline images, already base64. The HTML references them as `cid:<contentId>`. */
  attachments?: EmailAttachment[];
};

export type EmailSendResult = { id?: string };

/**
 * What sends a message.
 *
 * `configured` is false for the log transport: the server is honest that nothing left the machine,
 * and the admin screen can say so without knowing which implementation is behind this.
 */
export type EmailTransport = {
  readonly transport: "resend" | "log";
  readonly configured: boolean;
  readonly from: string;
  send(message: EmailMessage): Promise<EmailSendResult>;
};

export type EmailStatus = {
  configured: boolean;
  transport: "resend" | "log";
  from: string;
  /** True while the sender is Resend's test domain, which only delivers to the account owner. */
  testDomain: boolean;
};

export class EmailSendError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "EmailSendError";
  }
}
