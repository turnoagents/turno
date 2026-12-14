import { authenticateHttp } from "../auth";
import type {
  InterestSignupRecord,
  InterestStore,
  InterestUsage,
} from "./store";

export const DEFAULT_INTEREST_NOTIFY_EMAIL = "suporte@turnoagents.com";

export function interestNotifyEmail(
  env: Record<string, string | undefined> = process.env,
): string {
  return (
    env.TURNO_INTEREST_NOTIFY_EMAIL?.trim() || DEFAULT_INTEREST_NOTIFY_EMAIL
  );
}

export function interestSubject(
  record: Pick<InterestSignupRecord, "usage" | "wantsBusiness">,
): string {
  if (record.wantsBusiness) return "Interesse: empresa";
  return "Interesse: time";
}

export interface InterestNotifier {
  notifyInterest(
    record: InterestSignupRecord,
    recipient: string,
  ): void | Promise<void>;
}

/**
 * Default notifier: central does not ship an email provider yet, so this logs the structured
 * payload and leaves `notified_at` null for a real sender to wire in later.
 */
export const logInterestNotifier: InterestNotifier = {
  notifyInterest(record, recipient) {
    console.info(
      JSON.stringify({
        type: "central.interest_signup",
        to: recipient,
        subject: interestSubject(record),
        id: record.id,
        accountId: record.accountId,
        email: record.email,
        segment: record.segment,
        usage: record.usage,
        wantsBusiness: record.wantsBusiness,
        createdAt: record.createdAt,
      }),
    );
  },
};

function cleanOptionalText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, max);
  return trimmed.length > 0 ? trimmed : null;
}

function parseUsage(value: unknown): InterestUsage {
  if (value === "team" || value === "solo") return value;
  return null;
}

export function createInterestHandler(options: {
  store: InterestStore;
  secret: string;
  notifier?: InterestNotifier;
  notifyEmail?: string;
  now?: () => number;
}) {
  const notifier = options.notifier ?? logInterestNotifier;
  const notifyEmail = options.notifyEmail ?? interestNotifyEmail();
  const now = options.now ?? Date.now;

  return async function handle(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    if (url.pathname !== "/v1/interest") return null;
    if (request.method !== "POST") {
      return Response.json({ error: "Method not allowed." }, { status: 405 });
    }

    const identity = authenticateHttp(request, options.secret, now());
    if (!identity) {
      return Response.json({ error: "Unauthorized." }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== "object") {
      return Response.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    const usage = parseUsage(body.usage);
    const wantsBusiness = body.wantsBusiness === true;
    if (usage !== "team" && !wantsBusiness) {
      return Response.json(
        { error: "Interest requires team usage or business opt-in." },
        { status: 400 },
      );
    }

    const record = options.store.record({
      accountId: identity.accountId,
      email: cleanOptionalText(body.email, 254),
      segment: cleanOptionalText(body.segment, 80),
      usage,
      wantsBusiness,
      now: now(),
    });

    await notifier.notifyInterest(record, notifyEmail);
    return Response.json({ signup: record }, { status: 201 });
  };
}
