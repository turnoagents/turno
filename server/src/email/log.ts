import type { EmailMessage, EmailSendResult, EmailTransport } from "./types";

export type LoggedEmail = {
  type: "email-log";
  to: string;
  template: EmailMessage["template"];
  subject: string;
  at: string;
};

/**
 * The transport for development and tests: it records that a message would have gone out, and never
 * sends one.
 *
 * The body is deliberately absent, not merely unprinted. A reset or invitation link contains a
 * one-time token, and a log file is the last place it should survive: a log scraper with yesterday's
 * link is a second key to an account. Tests that need the URL take it from the store they control,
 * not from this line.
 */
export function createLogTransport(options: {
  sink?: (entry: LoggedEmail) => void;
  from: string;
}): EmailTransport {
  const sink =
    options.sink ??
    ((entry: LoggedEmail) => {
      console.info(JSON.stringify(entry));
    });

  return {
    transport: "log",
    configured: false,
    from: options.from,
    async send(message: EmailMessage): Promise<EmailSendResult> {
      sink({
        type: "email-log",
        to: message.to,
        template: message.template,
        subject: message.subject,
        at: new Date().toISOString(),
      });
      return {};
    },
  };
}
