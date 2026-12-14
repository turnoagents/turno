import {
  isOneOf,
  WAITLIST_AI,
  WAITLIST_AREAS,
  WAITLIST_CHANNELS,
  WAITLIST_NOTE_MAX,
  WAITLIST_OBJECTIVES,
  WAITLIST_OBJECTIVES_MAX,
  WAITLIST_PROFILES,
  WAITLIST_UTM_CONTENT_MAX,
  WAITLIST_UTM_MAX,
} from "@openbot/shared/waitlist-profile";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import { requireAdmin } from "../auth/guards";
import {
  type WaitlistApproval,
  WaitlistApprovalError,
} from "../beta/waitlist-approval";
import type { EmailLocale, EmailService } from "../email";
import { waitlistAlertEmail, waitlistReceivedEmail } from "../email/templates";
import { callerOf } from "../request-trust";
import {
  createWaitlistRateLimiter,
  type WaitlistRateLimiter,
} from "./rate-limit";
import type {
  WaitlistInput,
  WaitlistProfileInput,
  WaitlistStore,
} from "./store";
import { newWaitlistToken, WAITLIST_TOKEN_TTL_MS } from "./store";

/** A form post, not a file upload: 16 KB is generous for every field together. */
export const WAITLIST_MAX_BODY = 16 * 1024;

const ORIGINS = new Set([
  "empresas-ia-inclusa",
  "empresas-tarde-de-prova",
  "site-beta",
]);
/** Only the site's beta form asks; anything else means Portuguese, the page's default. */
const LOCALES = new Set(["pt-BR", "en"]);
const SIZES = new Set(["1 a 3", "4 a 10", "11 a 25", "mais de 25"]);
const WHERE_RUNS = new Set([
  "no meu computador",
  "no nosso servidor",
  "quero a IA inclusa",
  "não sei ainda",
]);
const FIELD_MAX = {
  email: 254,
  empresa: 120,
  nome: 120,
  contato: 120,
  tamanho: 40,
  rotina: 300,
  onde_roda: 40,
} as const;

type Field = keyof typeof FIELD_MAX;

function text(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  return typeof value === "string" ? value.trim() : "";
}

function validEmail(email: string): boolean {
  return (
    email.length <= FIELD_MAX.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  );
}

function valueFor(body: Record<string, unknown>, field: Field): string | null {
  const value = text(body, field);
  if (!value || value.length > FIELD_MAX[field]) return null;
  return value;
}

/**
 * A campaign name, as the site sends it, on either step (#615).
 *
 * Never a reason to refuse somebody's sign-up: a value over the ceiling is dropped, not answered
 * with an error, because the person did not type it and cannot fix it.
 */
function utmFor(
  body: Record<string, unknown>,
  field: string,
  max = WAITLIST_UTM_MAX,
): string | null {
  const value = text(body, field);
  if (!value || value.length > max) return null;
  return value;
}

function utmsOf(body: Record<string, unknown>) {
  return {
    utmSource: utmFor(body, "utm_source"),
    utmMedium: utmFor(body, "utm_medium"),
    utmCampaign: utmFor(body, "utm_campaign"),
    // `li-01-manifesto`: which post, for the campaign the person came from (#615).
    utmContent: utmFor(body, "utm_content", WAITLIST_UTM_CONTENT_MAX),
  };
}

/**
 * The same success for a stored row and a honeypot hit: a bot learns nothing. The older corporate
 * pages post a browser form and get a redirect; the site's beta form always gets its 201 JSON.
 */
function answer(
  context: Context,
  siteOrigins: readonly string[],
  origem: string,
  token?: { token: string; expiresAt: Date },
) {
  const origin = context.req.header("origin");
  if (origin && siteOrigins.includes(origin)) {
    context.header("Access-Control-Allow-Origin", origin);
    context.header("Vary", "Origin");
  }
  if (
    origem !== "site-beta" &&
    context.req.header("accept")?.includes("text/html")
  ) {
    return context.redirect("empresas.html?enviado=1#prova", 303);
  }
  /*
   * THE LINK THAT COMPLETES THIS SIGN-UP (#615). Handed to the site on the first step only, and
   * only where there is an address: the trial form has no row a person could come back to, and the
   * corporate page has no second step.
   */
  return context.json(
    token
      ? {
          ok: true,
          token: token.token,
          expiresAt: token.expiresAt.toISOString(),
        }
      : { ok: true },
    201,
  );
}

/** A list of slugs from one closed list, deduplicated, or null when the field was not sent. */
function choices(
  value: unknown,
  list: readonly string[],
  max?: number,
): { ok: true; value: string[] | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (!Array.isArray(value)) return { ok: false };
  const picked: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !list.includes(item)) return { ok: false };
    if (!picked.includes(item)) picked.push(item);
  }
  if (max !== undefined && picked.length > max) return { ok: false };
  return { ok: true, value: picked.length > 0 ? picked : null };
}

/** One slug from a closed list, or null when the field was not sent or came empty. */
function choice(
  value: unknown,
  list: readonly string[],
): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false };
  if (value === "") return { ok: true, value: null };
  return list.includes(value) ? { ok: true, value } : { ok: false };
}

export function createWaitlistRoutes(options: {
  store: Pick<
    WaitlistStore,
    "create" | "issueProfileToken" | "completeProfile"
  >;
  /** Kept for callers that have one origin; `siteOrigins` is the exact list the site uses. */
  siteOrigin?: string | null;
  siteOrigins?: readonly string[];
  limiter: WaitlistRateLimiter;
  /** Invalid posts have their own, looser bucket; they never spend a valid submitter's quota. */
  invalidLimiter?: WaitlistRateLimiter;
  /** A high ceiling for distributed abuse, independent of any one caller. */
  globalLimiter?: WaitlistRateLimiter;
  /** Tests name the caller; production uses the proxy-aware socket address, never a raw header. */
  clientKey?: (context: Context) => string;
  /** The clock the single-use link runs on. Tests shorten nothing but the wait; see `ttlMs`. */
  ttlMs?: number;
  /** Optional transactional alerts (admin notification + visitor confirmation) via Resend. */
  notify?: {
    email: Pick<EmailService, "sendMessage" | "configured">;
    adminEmails: readonly string[];
    appUrl: string;
  };
}) {
  const routes = new Hono();
  const siteOrigins =
    options.siteOrigins ?? (options.siteOrigin ? [options.siteOrigin] : []);
  const invalidLimiter =
    options.invalidLimiter ??
    createWaitlistRateLimiter({ limit: 30, windowMs: 60 * 60_000 });
  const globalLimiter =
    options.globalLimiter ??
    createWaitlistRateLimiter({ limit: 300, windowMs: 60 * 60_000 });
  const allowedOrigin = (origin: string | undefined) =>
    origin !== undefined && siteOrigins.includes(origin);
  /*
   * An empty list keeps the behaviour before SITE_ORIGINS: this route names no origin, and the
   * cross-site guard in front of every `/api` route decides. Only a configured list lets this route
   * refuse an origin itself, and then it must be exact.
   */
  const refusesOrigin = (origin: string | undefined) =>
    siteOrigins.length > 0 && origin !== undefined && !allowedOrigin(origin);

  /** The CORS answer both public steps give: the site's own origins, exact, and nothing else. */
  const allow = (context: Context) => {
    const origin = context.req.header("origin");
    if (allowedOrigin(origin)) {
      context.header("Access-Control-Allow-Origin", origin as string);
      context.header("Vary", "Origin");
    }
  };

  const preflight = (context: Context) => {
    const origin = context.req.header("origin");
    if (refusesOrigin(origin)) return context.body(null, 403);
    if (allowedOrigin(origin)) {
      context.header("Access-Control-Allow-Origin", origin as string);
      context.header("Vary", "Origin");
      context.header("Access-Control-Allow-Methods", "POST, OPTIONS");
      context.header("Access-Control-Allow-Headers", "Content-Type");
    }
    return context.body(null, 204);
  };

  routes.options("/", preflight);
  routes.options("/perfil", preflight);

  routes.post(
    "/",
    bodyLimit({ maxSize: WAITLIST_MAX_BODY }),
    async (context) => {
      const origin = context.req.header("origin");
      if (refusesOrigin(origin))
        return context.json({ error: "Origem não permitida." }, 403);

      const key =
        options.clientKey?.(context) ?? callerOf(context)?.address ?? "unknown";
      const invalid = () =>
        invalidLimiter.take(key)
          ? context.json({ error: "Confira os dados." }, 400)
          : context.json(
              { error: "Muitas tentativas. Tente de novo mais tarde." },
              429,
            );

      let body: Record<string, unknown>;
      try {
        body = (await context.req.parseBody()) as Record<string, unknown>;
      } catch {
        return invalid();
      }

      // A hidden field no person fills: anything in it is a bot. It spends the invalid-attempt
      // bucket, never the valid submitter's quota or the global ceiling, and always gets the same
      // 201 without a row. The take result is deliberately ignored: a bot learns nothing from this.
      if (text(body, "website")) {
        invalidLimiter.take(key);
        /*
         * A HONEYPOT HIT GETS A LINK TOO (#615). The shape of the answer is the same as a stored
         * one, token included; it is random and belongs to no row, so a bot that follows it finds
         * the same 410 a person finds after an expiry, and learns nothing about which it was.
         */
        return answer(context, siteOrigins, text(body, "origem"), {
          token: newWaitlistToken(),
          expiresAt: new Date(Date.now() + WAITLIST_TOKEN_TTL_MS),
        });
      }

      const origem = text(body, "origem");
      if (!ORIGINS.has(origem)) return invalid();

      let input: WaitlistInput;
      if (origem === "empresas-ia-inclusa" || origem === "site-beta") {
        const email = text(body, "email");
        if (!validEmail(email)) return invalid();
        // The site sends `idioma`; older pages do not. An unknown value is Portuguese rather
        // than a refusal, so a stale form still works and still reaches a person.
        const asked = text(body, "idioma");
        const locale =
          origem === "site-beta"
            ? LOCALES.has(asked)
              ? asked
              : "pt-BR"
            : null;
        input = {
          origin: origem,
          email,
          company: null,
          name: null,
          contact: null,
          size: null,
          routine: null,
          whereRuns: null,
          locale,
          ...utmsOf(body),
        };
      } else {
        const company = valueFor(body, "empresa");
        const name = valueFor(body, "nome");
        const contact = valueFor(body, "contato");
        const size = valueFor(body, "tamanho");
        const routine = valueFor(body, "rotina");
        const whereRuns = valueFor(body, "onde_roda");
        if (
          !company ||
          !name ||
          !contact ||
          !size ||
          !routine ||
          !whereRuns ||
          !SIZES.has(size) ||
          !WHERE_RUNS.has(whereRuns)
        )
          return invalid();
        const asked = text(body, "idioma");
        const locale = LOCALES.has(asked) ? asked : "pt-BR";
        input = {
          origin: origem,
          email: null,
          company,
          name,
          contact,
          size,
          routine,
          whereRuns,
          locale,
          ...utmsOf(body),
        };
      }

      // Per-client first: a caller already at its own ceiling must not spend the site-wide
      // safety budget, or one caller could deny the form to everybody (the #493 review's red).
      if (!options.limiter.take(key))
        return context.json(
          { error: "Muitas tentativas. Tente de novo mais tarde." },
          429,
        );
      if (!globalLimiter.take("waitlist"))
        return context.json(
          { error: "Muitas tentativas. Tente de novo mais tarde." },
          429,
        );

      let created: { id: string };
      try {
        created = await options.store.create(input);
      } catch {
        // The person's fields never reach a log, including on a database failure.
        return context.json(
          { error: "Não foi possível guardar agora. Tente de novo." },
          503,
        );
      }

      if (options.notify) {
        const { email, adminEmails, appUrl } = options.notify;
        const adminUrl = `${appUrl.replace(/\/+$/, "")}/settings`;
        const emailLocale: EmailLocale = input.locale === "en" ? "en" : "pt-BR";
        const tasks: Promise<unknown>[] = [];

        const seenAdmins = new Set<string>();
        for (const rawAdmin of adminEmails) {
          const target = rawAdmin.trim();
          const keyAddr = target.toLowerCase();
          if (!target || seenAdmins.has(keyAddr)) continue;
          seenAdmins.add(keyAddr);
          tasks.push(
            email.sendMessage(
              waitlistAlertEmail({
                to: target,
                origin: input.origin,
                adminUrl,
                email: input.email,
                company: input.company,
                name: input.name,
                contact: input.contact,
                size: input.size,
                routine: input.routine,
                whereRuns: input.whereRuns,
                locale: input.locale,
                utmSource: input.utmSource,
                utmMedium: input.utmMedium,
                utmCampaign: input.utmCampaign,
                utmContent: input.utmContent,
              }),
              { skipRateLimit: true },
            ),
          );
        }

        const visitorEmail =
          input.email ??
          (input.contact && validEmail(input.contact) ? input.contact : null);
        if (visitorEmail) {
          tasks.push(
            email.sendMessage(
              waitlistReceivedEmail({
                to: visitorEmail,
                kind:
                  input.origin === "empresas-tarde-de-prova" ? "trial" : "beta",
                locale: emailLocale,
                name: input.name,
                company: input.company,
                routine: input.routine,
              }),
            ),
          );
        }

        if (tasks.length > 0) {
          await Promise.allSettled(tasks);
        }
      }
      /*
       * THE SINGLE-USE LINK (#615). Only the two forms that ask for an address get one: the trial
       * form has no person to come back to, and the corporate page has no second step. A failure to
       * issue it is not a failure of the sign-up — the row is already stored — so the person still
       * sees the success they earned and the site simply does not offer the second step.
       */
      if (input.email) {
        try {
          const issued = await options.store.issueProfileToken(created.id, {
            ...(options.ttlMs ? { ttlMs: options.ttlMs } : {}),
          });
          return answer(context, siteOrigins, origem, issued);
        } catch {
          return answer(context, siteOrigins, origem);
        }
      }
      return answer(context, siteOrigins, origem);
    },
  );

  /*
   * THE OPTIONAL SECOND STEP (#615).
   *
   * It completes the entry the token names and never one named by the request: the body's only
   * credential is the token, and an `email` sent here is ignored, so knowing an address is never
   * enough to change somebody's row. Every field is optional; a value outside its closed list is a
   * 400 and an unknown, spent or expired token is the same 410, without saying which.
   *
   * Same origins, same rate limit as the first step: it is the same form, one click later.
   */
  routes.post(
    "/perfil",
    bodyLimit({ maxSize: WAITLIST_MAX_BODY }),
    async (context) => {
      const origin = context.req.header("origin");
      if (refusesOrigin(origin))
        return context.json({ error: "Origem não permitida." }, 403);
      allow(context);

      const key =
        options.clientKey?.(context) ?? callerOf(context)?.address ?? "unknown";
      const invalid = () =>
        invalidLimiter.take(key)
          ? context.json({ error: "Confira os dados." }, 400)
          : context.json(
              { error: "Muitas tentativas. Tente de novo mais tarde." },
              429,
            );

      let body: unknown;
      try {
        body = await context.req.json();
      } catch {
        return invalid();
      }
      if (!body || typeof body !== "object" || Array.isArray(body))
        return invalid();
      const fields = body as Record<string, unknown>;

      // Per-client first, then the site-wide ceiling, exactly as the first step does.
      if (!options.limiter.take(key))
        return context.json(
          { error: "Muitas tentativas. Tente de novo mais tarde." },
          429,
        );
      if (!globalLimiter.take("waitlist"))
        return context.json(
          { error: "Muitas tentativas. Tente de novo mais tarde." },
          429,
        );

      const token = text(fields, "token");
      if (!token || token.length > 200) return invalid();

      const profile = choice(fields.perfil, WAITLIST_PROFILES);
      const area = choice(fields.area, WAITLIST_AREAS);
      const objectives = choices(
        fields.objetivos,
        WAITLIST_OBJECTIVES,
        WAITLIST_OBJECTIVES_MAX,
      );
      const ai = choices(fields.ia, WAITLIST_AI);
      const channel = choice(fields.canal, WAITLIST_CHANNELS);
      if (!profile.ok || !area.ok || !objectives.ok || !ai.ok || !channel.ok)
        return invalid();

      const rawNote = fields.livre;
      if (
        rawNote !== undefined &&
        rawNote !== null &&
        typeof rawNote !== "string"
      )
        return invalid();
      const note = typeof rawNote === "string" ? rawNote.trim() : "";
      if (note.length > WAITLIST_NOTE_MAX) return invalid();

      const input: WaitlistProfileInput = {
        profile: profile.value,
        area: area.value,
        objectives: objectives.value,
        aiTools: ai.value,
        channel: channel.value,
        note: note || null,
        ...utmsOf(fields),
      };

      let completed: { entryId: string } | null;
      try {
        completed = await options.store.completeProfile(token, input);
      } catch {
        return context.json(
          { error: "Não foi possível guardar agora. Tente de novo." },
          503,
        );
      }
      /*
       * ONE ANSWER FOR EVERY REFUSAL. Unknown, spent and expired are the same 410, because telling
       * them apart tells somebody probing links which of their guesses once existed.
       */
      if (!completed)
        return context.json({ error: "Este link não vale mais." }, 410);
      return context.json({ ok: true });
    },
  );

  return routes;
}

/** The admin read and the one action that turns an entry into a beta invitation. */
export function createWaitlistAdminRoutes(options: {
  store: Pick<WaitlistStore, "list" | "find">;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  approve?: (input: {
    actor: { email: string; id: string };
    entry: {
      email: string | null;
      name: string | null;
      origin: string;
      locale: string | null;
    };
    emailOverride?: unknown;
  }) => Promise<WaitlistApproval>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", options.requireUser);

  /**
   * A filter value from the query string, checked against its list (#615).
   *
   * An unknown value is refused rather than ignored: a screen that names a filter from the closed
   * lists only fails when something other than the screen is calling, and answering with every row
   * would look like the filter worked.
   */
  const filterFor = (
    context: Context,
    name: string,
    list: readonly string[],
  ): { ok: true; value: string | null } | { ok: false } => {
    const value = context.req.query(name);
    if (value === undefined || value === "") return { ok: true, value: null };
    return isOneOf(list, value) ? { ok: true, value } : { ok: false };
  };

  routes.get("/", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    const profile = filterFor(context, "perfil", WAITLIST_PROFILES);
    const area = filterFor(context, "area", WAITLIST_AREAS);
    const channel = filterFor(context, "canal", WAITLIST_CHANNELS);
    if (!profile.ok || !area.ok || !channel.ok)
      return context.json({ error: "Confira os filtros." }, 400);
    /*
     * THE POST'S OWN ID (#615). `utm_content` is a value the campaign sets (`li-01-manifesto`), so
     * the screen filters it as text: trimmed, at most as long as the column accepts, and matched as
     * part of a value by the store. Anything longer is a refusal rather than a silent no-match.
     */
    const utmContent = (context.req.query("utm_content") ?? "").trim();
    if (utmContent.length > WAITLIST_UTM_CONTENT_MAX)
      return context.json({ error: "Confira os filtros." }, 400);
    return context.json({
      entries: await options.store.list(200, {
        profile: profile.value,
        area: area.value,
        channel: channel.value,
        utmContent: utmContent || null,
      }),
    });
  });
  routes.post("/:id/approve", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    if (!options.approve)
      return context.json(
        {
          error: "approval_unavailable",
          message:
            "This deployment cannot send invitations. / Esta instalação não consegue enviar convites.",
        },
        503,
      );
    const entry = await options.store.find(context.req.param("id"));
    if (!entry)
      return context.json(
        {
          error: "waitlist_entry_not_found",
          message:
            "That waitlist entry does not exist. / Essa inscrição da lista de espera não existe.",
        },
        404,
      );
    const body = (await context.req.json().catch(() => null)) as {
      email?: unknown;
    } | null;
    try {
      return context.json(
        await options.approve({
          actor: {
            email: context.var.actor.email,
            id: context.var.actor.id,
          },
          entry: {
            email: entry.email,
            name: entry.name,
            origin: entry.origin,
            locale: entry.locale,
          },
          emailOverride: body?.email,
        }),
        201,
      );
    } catch (error) {
      if (error instanceof WaitlistApprovalError)
        return context.json(
          { error: "approval_refused", message: error.message },
          error.status,
        );
      throw error;
    }
  });
  return routes;
}
