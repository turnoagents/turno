/**
 * The Claude Plan accounts: named, each signed in with the official Claude Code CLI.
 *
 * Thin on purpose. The login itself belongs to the CLI (see `agents/claude-code.ts`): this route
 * opens it, shows only the page it printed, hands it the code the person pasted and reports what
 * `claude auth status --json` says. No token is read, stored or returned, and nothing here runs
 * the OAuth protocol on its own.
 */
import { Hono, type MiddlewareHandler } from "hono";
import type { createClaudeCodeAccounts } from "../agents/claude-code";
import type { AppVariables } from "../auth/guards";

const idPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createClaudeCodeRoutes(deps: {
  accounts: ReturnType<typeof createClaudeCodeAccounts>;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  /**
   * Told when a plan account appears, connects or goes (#456).
   *
   * A plan's models are `agentOnly` in the person's catalogue, and that catalogue is held for thirty
   * seconds: without this, signing a plan in leaves the screen saying there is nothing to run until
   * the copy expires. The route does not know what the catalogue is, so it reports the event instead.
   */
  onAccountsChanged?: (actorId: string) => void;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", deps.requireUser);
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  const failure = (error: unknown, fallback: string) => {
    const code = error instanceof Error ? error.message : "";
    if (code === "claude_code_not_installed")
      return {
        error: "claude_code_not_installed",
        message:
          "O Claude Code não está instalado neste computador. Instale pelo site oficial do Claude Code e tente de novo.",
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

  /** Every account, with whether the CLI says it is signed in. */
  /** The person's own accounts, never anybody else's. */
  routes.get("/", async (c) => {
    return c.json(await deps.accounts.list(c.var.actor.id));
  });

  /** A new named account: its folders exist from here, its login is a separate step. */
  routes.post("/", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      label?: unknown;
    } | null;
    const label = typeof body?.label === "string" ? body.label : "";
    try {
      return c.json(
        {
          account: await (async () => {
            const added = await deps.accounts.add(c.var.actor.id, label);
            deps.onAccountsChanged?.(c.var.actor.id);
            return added;
          })(),
        },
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

  /** Off the list, and its login off this machine (#467). */
  routes.delete("/:accountId", async (c) => {
    const id = c.req.param("accountId");
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    const removed = await deps.accounts.remove(c.var.actor.id, id);
    if (removed) deps.onAccountsChanged?.(c.var.actor.id);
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
   * Opens the CLI's own sign-in and answers with the page it printed. The person signs in there and
   * pastes the code back; nothing about the credential ever passes through here.
   */
  routes.post("/:accountId/login", async (c) => {
    const id = c.req.param("accountId");
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    /*
     * A RECONNECT ASKS FOR A NEW SIGN-IN (#467 review v3, point 2). The screen sends
     * `{reconnect: true}` for the account whose login went bad; it used to be read by nobody, and
     * the server answered `already-connected` because a credential file was still there. The flag
     * now reaches `login`, which ends the old login and opens the page.
     */
    const body = (await c.req.json().catch(() => null)) as {
      reconnect?: unknown;
    } | null;
    const reconnect = body?.reconnect === true;
    try {
      const login = await deps.accounts.login(c.var.actor.id, id, {
        reconnect,
      });
      deps.onAccountsChanged?.(c.var.actor.id);
      if (login.url === "already-connected")
        return c.json({ connected: true, login: { ...login, url: null } }, 200);
      return c.json({ login }, 202);
    } catch (error) {
      const answer = failure(
        error,
        "Não foi possível abrir o login do Claude Code. Tente de novo.",
      );
      // An account that is not the caller's is answered exactly as one that does not exist.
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

  /** The code the Claude page shows, handed to the CLI's stdin. */
  routes.post("/:accountId/login/:loginId/code", async (c) => {
    const loginId = c.req.param("loginId");
    if (!idPattern.test(loginId))
      return c.json({ error: "invalid_request" }, 400);
    const body = (await c.req.json().catch(() => null)) as {
      code?: unknown;
    } | null;
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    if (!code || code.length > 1024 || /[\r\n]/.test(code))
      return c.json(
        {
          error: "invalid_request",
          message: "Cole o código que apareceu na página do Claude.",
        },
        400,
      );
    const result = await deps.accounts.code(c.var.actor.id, loginId, code);
    if (!result.accepted)
      return c.json(
        {
          error: result.error ?? "not_awaiting_code",
          message:
            result.error === "invalid_code"
              ? "Esse código não parece completo. Copie de novo o que a página mostrou."
              : "Este login não está esperando um código. Comece de novo.",
        },
        409,
      );
    return c.json({ submitted: true }, 202);
  });

  /**
   * Single-use loopback callback relay from the Mac Desktop shell to the Claude CLI's own
   * `127.0.0.1:<port>/callback` listener (#809). Never logs or echoes `code` or `state`.
   */
  routes.post("/:accountId/login/:loginId/callback", async (c) => {
    const accountId = c.req.param("accountId");
    const loginId = c.req.param("loginId");
    if (!idPattern.test(accountId) || !idPattern.test(loginId))
      return c.json({ error: "invalid_request" }, 400);
    const body = (await c.req.json().catch(() => null)) as {
      path?: unknown;
      query?: unknown;
    } | null;
    const query = typeof body?.query === "string" ? body.query : "";
    const path = typeof body?.path === "string" ? body.path : undefined;
    if (
      !query ||
      query.length > 8192 ||
      /[\r\n]/.test(query) ||
      (path !== undefined && (path.length > 256 || /[\r\n]/.test(path)))
    ) {
      return c.json({ error: "invalid_request" }, 400);
    }
    const result = await deps.accounts.relayCallback(
      c.var.actor.id,
      accountId,
      loginId,
      { path, query },
    );
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    if (result.status >= 400) {
      return c.json(
        { error: "callback_rejected", relayed: false, accepted: false },
        422,
      );
    }
    return c.json({ relayed: true, status: result.status }, 200);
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

  /** One account's plan windows, read through Hermes inside that account's own folders. */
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
        connected: await (async () => {
          const still = await deps.accounts.logout(c.var.actor.id, id);
          deps.onAccountsChanged?.(c.var.actor.id);
          return !still;
        })(),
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
