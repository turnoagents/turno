import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import type { AppVariables, AuthService } from "../auth/guards";
import { type BetaInviteStore, normalizeBetaInviteEmail } from "./invites";
import { invitationRefusalMessage } from "./waitlist-approval";

/**
 * The half of the invitation flow the sign-up screen talks to.
 *
 * `GET /` answers whether a link is still good and which address it is for; the screen prefills
 * that address and does not let it be edited. `POST /sign-up` forwards to Better Auth's own
 * sign-up endpoint with the token in a header, so the password hash, session and cookie are
 * Better Auth's; this router only refuses before that when the link is bad.
 */
export function createBetaInviteAuthRoutes(deps: {
  store: BetaInviteStore;
  auth?: AuthService;
  requestUrl?: string;
  /**
   * The public address the app is served at (BETTER_AUTH_URL). Behind a reverse proxy the request
   * this route receives carries the internal address, which is not a trusted origin, so the
   * forwarded sign-up must name the public one or Better Auth refuses it with "Invalid origin".
   */
  publicUrl?: string;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/", async (context) => {
    const token = context.req.query("token") ?? "";
    const found = await deps.store.checkToken(token);
    if (!found)
      return context.json(
        {
          valid: false,
          error: "invite_invalid",
          message: invitationRefusalMessage(
            "invalid",
            context.req.header("accept-language"),
          ),
          ...(deps.requestUrl ? { requestUrl: deps.requestUrl } : {}),
        },
        410,
      );
    /*
     * The link is also left as an HttpOnly cookie for the provider leg. Google does not come back
     * through the password endpoint, so the account-creation hook reads this instead of a header;
     * it is the same token and expires when the link does. SameSite=Lax covers the top-level
     * navigation back from the provider without exposing the value to page scripts.
     */
    setCookie(context, "openbot_beta_invite", token, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      secure: new URL(context.req.url).protocol === "https:",
      maxAge: Math.max(
        1,
        Math.floor((found.expiresAt.getTime() - Date.now()) / 1000),
      ),
    });
    return context.json({
      valid: true,
      email: found.email,
      expiresAt: found.expiresAt.toISOString(),
      ...(deps.requestUrl ? { requestUrl: deps.requestUrl } : {}),
    });
  });

  routes.post("/sign-up", async (context) => {
    if (!deps.auth)
      return context.json(
        {
          error: "sign_up_unavailable",
          message:
            "This deployment has no sign-in. / Esta instalação não tem cadastro.",
        },
        503,
      );
    const body = (await context.req.json().catch(() => null)) as {
      token?: unknown;
      email?: unknown;
      password?: unknown;
      name?: unknown;
    } | null;
    const token = typeof body?.token === "string" ? body.token : "";
    const email = normalizeBetaInviteEmail(body?.email);
    const password = typeof body?.password === "string" ? body.password : "";
    if (!token || !email || !password)
      return context.json(
        {
          error: "invite_fields_required",
          message:
            "The invitation, email and password are required. / O convite, o e-mail e a senha são obrigatórios.",
        },
        400,
      );
    const found = await deps.store.checkToken(token);
    if (!found)
      return context.json(
        {
          error: "invite_invalid",
          message: invitationRefusalMessage(
            "invalid",
            context.req.header("accept-language"),
          ),
          ...(deps.requestUrl ? { requestUrl: deps.requestUrl } : {}),
        },
        410,
      );
    if (found.email !== email)
      return context.json(
        {
          error: "invite_email_mismatch",
          message: invitationRefusalMessage(
            "email",
            context.req.header("accept-language"),
          ),
        },
        403,
      );

    const origin = new URL(deps.publicUrl ?? context.req.url).origin;
    const forwarded = new Headers({
      "content-type": "application/json",
      "x-openbot-invite-token": token,
    });
    const language = context.req.header("accept-language");
    if (language) forwarded.set("accept-language", language);
    forwarded.set("origin", origin);
    const response = await deps.auth.handler(
      new Request(`${origin}/api/auth/sign-up/email`, {
        method: "POST",
        headers: forwarded,
        body: JSON.stringify({
          email,
          password,
          name:
            typeof body?.name === "string" && body.name.trim()
              ? body.name.trim()
              : email,
        }),
      }),
    );
    return response;
  });

  return routes;
}
