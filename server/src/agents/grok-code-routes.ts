/**
 * The xAI Plan accounts: signed in with the official `grok` CLI.
 *
 * Thin on purpose. The sign-in belongs to the CLI (see `agents/grok-code.ts`): this route opens it,
 * shows the device page and code it printed, and reports whether the credential landed. No token is
 * read, stored or returned, and nothing here speaks xAI's OAuth protocol or calls the CLI's private
 * endpoints.
 */
import { Hono, type MiddlewareHandler } from "hono";
import type { createGrokAccounts } from "../agents/grok-code";
import type { AppVariables } from "../auth/guards";

const idPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createGrokCodeRoutes(deps: {
  accounts: ReturnType<typeof createGrokAccounts>;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser);
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  const failure = (error: unknown, fallback: string) => {
    const code = error instanceof Error ? error.message : "";
    if (code === "grok_not_installed")
      return {
        error: "grok_not_installed",
        message:
          "O Grok CLI não está instalado neste computador. Instale pelo site oficial da xAI e tente de novo.",
      } as const;
    if (code === "account_not_found")
      return {
        error: "account_not_found",
        message: "Esta conta não está mais na lista. Atualize a tela.",
      } as const;
    if (code === "login_in_progress")
      return {
        error: "login_in_progress",
        message:
          "Já há um login em andamento para esta conta. Conclua ou cancele.",
      } as const;
    if (code === "invalid_label")
      return {
        error: "invalid_request",
        message: "Dê um nome de até 80 caracteres para a conta.",
      } as const;
    return { error: "login_failed", message: fallback } as const;
  };

  /** Every account of the caller, with whether the CLI has a credential for it. */
  routes.get("/", async (c) =>
    c.json(await deps.accounts.list(c.var.actor.id)),
  );

  /** A new named account: its folders exist from here, its login is a separate step. */
  routes.post("/", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      label?: unknown;
    } | null;
    const label = typeof body?.label === "string" ? body.label : "";
    try {
      return c.json(
        { account: await deps.accounts.add(c.var.actor.id, label) },
        201,
      );
    } catch (error) {
      const answer = failure(
        error,
        "Não foi possível criar a conta. Tente de novo.",
      );
      return c.json(answer, answer.error === "invalid_request" ? 400 : 502);
    }
  });

  /** Off the list, and its credentials with it. */
  routes.delete("/:accountId", async (c) => {
    const id = c.req.param("accountId");
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    const removed = await deps.accounts.remove(c.var.actor.id, id);
    return removed
      ? c.json({ removed: true })
      : c.json(
          {
            error: "account_not_found",
            message: "Esta conta não está mais na lista.",
          },
          404,
        );
  });

  /**
   * Opens the CLI's device sign-in and answers with the page and the code it printed. The person
   * approves there; the CLI polls and saves the credential itself, so there is nothing to paste.
   */
  routes.post("/:accountId/login", async (c) => {
    const id = c.req.param("accountId");
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    try {
      const login = await deps.accounts.login(c.var.actor.id, id);
      if (login.url === "already-connected")
        return c.json({ connected: true, login: { ...login, url: null } }, 200);
      return c.json({ login }, 202);
    } catch (error) {
      const answer = failure(
        error,
        "Não foi possível abrir o login do Grok. Tente de novo.",
      );
      return c.json(
        answer,
        answer.error === "account_not_found"
          ? 404
          : answer.error === "login_in_progress"
            ? 409
            : 502,
      );
    }
  });

  /** Where the sign-in stands. A terminal answer is remembered for a while, then dropped. */
  routes.get("/:accountId/login/:loginId", async (c) => {
    const loginId = c.req.param("loginId");
    if (!idPattern.test(loginId))
      return c.json({ error: "invalid_request" }, 400);
    const login = await deps.accounts.wait(c.var.actor.id, loginId);
    if (!login) return c.json({ error: "not_found" }, 404);
    return c.json({
      login,
      ...(login.status === "done" ? { connected: true } : {}),
    });
  });

  routes.delete("/:accountId/login/:loginId", (c) => {
    const loginId = c.req.param("loginId");
    if (!idPattern.test(loginId))
      return c.json({ error: "invalid_request" }, 400);
    return deps.accounts.cancel(c.var.actor.id, loginId)
      ? c.json({ cancelled: true })
      : c.json({ error: "not_found" }, 404);
  });

  /** One account's weekly ring, read from the CLI's own `x.ai/billing` over ACP. */
  routes.get("/:accountId/usage", async (c) => {
    const id = c.req.param("accountId");
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    try {
      return c.json({ usage: await deps.accounts.usage(c.var.actor.id, id) });
    } catch (error) {
      const answer = failure(error, "Não foi possível ler o uso desta conta.");
      return c.json(answer, answer.error === "account_not_found" ? 404 : 502);
    }
  });

  /** Sign out through the CLI itself, so the account really leaves this machine. */
  routes.post("/:accountId/logout", async (c) => {
    const id = c.req.param("accountId");
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    try {
      return c.json({
        connected: !(await deps.accounts.logout(c.var.actor.id, id)),
      });
    } catch (error) {
      const answer = failure(
        error,
        "Não foi possível desconectar esta conta. Tente de novo.",
      );
      return c.json(answer, answer.error === "account_not_found" ? 404 : 502);
    }
  });

  return routes;
}
