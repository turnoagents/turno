import { createLogTransport } from "./log";
import { createEmailRateLimiter, type EmailRateLimiter } from "./rate-limit";
import { createResendTransport } from "./resend";
import { renderEmail } from "./templates";
import type {
  EmailLocale,
  EmailMessage,
  EmailStatus,
  EmailTemplate,
  EmailTransport,
} from "./types";

export type {
  EmailLocale,
  EmailMessage,
  EmailStatus,
  EmailTemplate,
} from "./types";
export { EmailSendError } from "./types";

export class EmailRateLimitedError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("Too many emails for this address. Try again later.");
    this.name = "EmailRateLimitedError";
  }
}

function addressOf(from: string): string {
  const bracketed = from.match(/<([^>]+)>/)?.[1];
  return (bracketed ?? from).trim().toLowerCase();
}

function isTestDomain(from: string): boolean {
  return addressOf(from).endsWith("@resend.dev");
}

export type EmailService = {
  readonly transport: EmailTransport["transport"];
  readonly configured: boolean;
  readonly from: string;
  readonly limiter: EmailRateLimiter;
  status(): EmailStatus;
  /** Send a pre-rendered message through the active transport. */
  sendMessage(
    message: EmailMessage,
    options?: { skipRateLimit?: boolean },
  ): Promise<{ id?: string }>;
  /** Render and send one of the transactional templates. Throws on transport or rate-limit refusal. */
  sendTemplate(
    template: EmailTemplate,
    input: {
      to: string;
      name?: string | null;
      url: string;
      invitedBy?: string | null;
      waitlist?: boolean;
      locale?: EmailLocale;
      /** The six digits of a security code; never sent by the other templates. */
      code?: string;
      /** Which security notice this is, when the template is `security-notice`. */
      event?:
        | "enabled"
        | "disabled"
        | "recovery_regenerated"
        | "account_locked";
    },
  ): Promise<{ id?: string }>;
  /** The rendered message, for tests and for a caller that wants to inspect it without sending. */
  render(
    template: EmailTemplate,
    input: {
      to: string;
      name?: string | null;
      url: string;
      invitedBy?: string | null;
      waitlist?: boolean;
      locale?: EmailLocale;
      code?: string;
      event?:
        | "enabled"
        | "disabled"
        | "recovery_regenerated"
        | "account_locked";
    },
  ): EmailMessage;
};

/**
 * The one place the deployment decides whether email leaves the machine.
 *
 * With `RESEND_API_KEY` it is Resend; without it, the log transport. The branch is here rather than
 * in each caller so invitation, reset and verification cannot disagree about what "configured"
 * means, and so the key is read once and never passed around.
 */
export function createEmailService(options: {
  apiKey?: string;
  from: string;
  replyTo?: string;
  fetch?: typeof fetch;
  logSink?: Parameters<typeof createLogTransport>[0]["sink"];
  limiter?: EmailRateLimiter;
}): EmailService {
  const transport: EmailTransport = options.apiKey
    ? createResendTransport({
        apiKey: options.apiKey,
        from: options.from,
        ...(options.replyTo ? { replyTo: options.replyTo } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
      })
    : createLogTransport({
        from: options.from,
        ...(options.logSink ? { sink: options.logSink } : {}),
      });
  const limiter = options.limiter ?? createEmailRateLimiter();

  return {
    transport: transport.transport,
    configured: transport.configured,
    from: transport.from,
    limiter,
    status: () => ({
      configured: transport.configured,
      transport: transport.transport,
      from: transport.from,
      testDomain: isTestDomain(transport.from),
    }),
    render: (template, input) => renderEmail(template, input),
    async sendMessage(message, sendOptions) {
      const key = `${message.template}:${message.to.toLowerCase()}`;
      if (!sendOptions?.skipRateLimit) {
        const decision = limiter.check(key);
        if (!decision.allowed)
          throw new EmailRateLimitedError(decision.retryAfterSeconds);
      }
      const result = await transport.send(message);
      if (!sendOptions?.skipRateLimit) limiter.record(key);
      return result;
    },
    async sendTemplate(template, input) {
      const decision = limiter.check(`${template}:${input.to.toLowerCase()}`);
      if (!decision.allowed)
        throw new EmailRateLimitedError(decision.retryAfterSeconds);
      const message = renderEmail(template, input);
      const result = await transport.send(message);
      limiter.record(`${template}:${input.to.toLowerCase()}`);
      return result;
    },
  };
}
