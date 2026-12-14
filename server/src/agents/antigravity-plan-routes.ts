/**
 * The Antigravity Plan accounts: named, each signed in with the official Google CLI.
 *
 * Thin on purpose, like the Claude Plan route. The login belongs to the CLI (see
 * `agents/antigravity-plan.ts`): this route downloads the pinned binary, opens the CLI's sign-in,
 * shows only the Google page it printed, hands it the pasted code and reports whether the account
 * is connected. No token is read, stored or returned.
 */
import { Hono, type MiddlewareHandler } from "hono";
import type { createAntigravityPlanAccounts } from "../agents/antigravity-plan";
import type { AppVariables } from "../auth/guards";

const idPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createAntigravityPlanRoutes(deps: {
  accounts: ReturnType<typeof createAntigravityPlanAccounts>;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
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
    if (code === "antigravity_not_installed")
      return {
        error: "antigravity_not_installed",
        message:
          "O Antigravity não está instalado neste computador. Baixe pelo botão e tente de novo.",
      } as const;
    if (code === "antigravity_binary_hash_mismatch")
      return {
        error: "antigravity_binary_hash_mismatch",
        message:
          "O arquivo do Antigravity não confere com a versão oficial. Baixe de novo.",
      } as const;
    if (code === "antigravity_download_host_refused")
      return {
        error: "antigravity_download_host_refused",
        message: "O download não veio do endereço oficial do Google.",
      } as const;
    if (code === "antigravity_archive_hash_mismatch")
      return {
        error: "antigravity_download_failed",
        message: "O download do Antigravity veio corrompido. Tente de novo.",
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

  /** Whether the pinned CLI is installed, and every account of the session's actor. */
  routes.get("/", async (c) =>
    c.json(await deps.accounts.list(c.var.actor.id)),
  );

  /** Download and verify the official CLI. Never inside the installer. */
  routes.post("/install", async (c) => {
    try {
      return c.json(await deps.accounts.install());
    } catch (error) {
      const answer = failure(
        error,
        "Não foi possível baixar o Antigravity. Tente de novo.",
      );
      return c.json(answer, 502);
    }
  });

  routes.post("/", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      label?: unknown;
    } | null;
    const label = typeof body?.label === "string" ? body.label : "";
    try {
      const account = await deps.accounts.add(c.var.actor.id, label);
      deps.onAccountsChanged?.(c.var.actor.id);
      return c.json({ account }, 201);
    } catch (error) {
      const answer = failure(
        error,
        "Não foi possível criar a conta. Tente de novo.",
      );
      return c.json(answer, answer.error === "invalid_request" ? 400 : 502);
    }
  });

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

  /** Opens the CLI's own sign-in and answers with the page it printed. */
  routes.post("/:accountId/login", async (c) => {
    const id = c.req.param("accountId");
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    const body = (await c.req.json().catch(() => null)) as {
      reconnect?: unknown;
    } | null;
    const reconnect = body?.reconnect === true;
    try {
      const login = await deps.accounts.login(c.var.actor.id, id, {
        reconnect,
      });
      if (login.url === "already-connected") {
        deps.onAccountsChanged?.(c.var.actor.id);
        return c.json({ connected: true, login: { ...login, url: null } }, 200);
      }
      return c.json({ login }, 202);
    } catch (error) {
      const answer = failure(
        error,
        "Não foi possível abrir o login do Antigravity. Tente de novo.",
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

  /** The code (or the full redirect URL) the Google page shows. */
  routes.post("/:accountId/login/:loginId/code", async (c) => {
    const loginId = c.req.param("loginId");
    if (!idPattern.test(loginId))
      return c.json({ error: "invalid_request" }, 400);
    const body = (await c.req.json().catch(() => null)) as {
      code?: unknown;
    } | null;
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    if (!code || code.length > 4096 || /[\r\n]/.test(code))
      return c.json(
        {
          error: "invalid_request",
          message: "Cole o código que apareceu na página do Google.",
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

  /** Where the sign-in stands. */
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

  /**
   * Relay the loopback OAuth callback captured by the Mac Desktop host listener into the
   * container's `127.0.0.1:<port>/auth/callback` (#77).
   */
  routes.post("/:accountId/login/:loginId/callback", async (c) => {
    const accountId = c.req.param("accountId");
    const loginId = c.req.param("loginId");
    if (!idPattern.test(accountId) || !idPattern.test(loginId)) {
      return c.json({ error: "invalid_request" }, 400);
    }
    const body = (await c.req.json().catch(() => null)) as {
      path?: unknown;
      query?: unknown;
    } | null;
    if (!body || typeof body.query !== "string") {
      return c.json({ error: "invalid_request" }, 400);
    }
    const path = typeof body.path === "string" ? body.path : undefined;
    const result = await deps.accounts.relayCallback(c.var.actor.id, loginId, {
      path,
      query: body.query,
    });
    if (!result.ok) {
      return c.json(
        {
          error: result.error,
          ...(result.message ? { message: result.message } : {}),
          ...(result.messageEn ? { messageEn: result.messageEn } : {}),
        },
        result.status,
      );
    }
    return c.json(
      {
        relayed: true,
        status: result.status,
        ...(result.message ? { message: result.message } : {}),
        ...(result.messageEn ? { messageEn: result.messageEn } : {}),
      },
      200,
    );
  });

  /** One account's plan windows, if the CLI exposes them. */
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

  /** Sign out: the account's own folders go, never the machine's Google session. */
  routes.post("/:accountId/logout", async (c) => {
    const id = c.req.param("accountId");
    if (!idPattern.test(id)) return c.json({ error: "invalid_request" }, 400);
    try {
      await deps.accounts.logout(c.var.actor.id, id);
      deps.onAccountsChanged?.(c.var.actor.id);
      const account = (await deps.accounts.list(c.var.actor.id)).accounts.find(
        (item) => item.id === id,
      );
      return c.json({ connected: account?.connected === true });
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
