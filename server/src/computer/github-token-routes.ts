import { Hono } from "hono";
import { type AuditStore, recordAuditEvent } from "../audit";
import { GithubUseError } from "../identity/github-token-use";
import type { RunTokens } from "./run-tokens";

/**
 * Where a Bot's computer asks for the person's TurnoGit token for one run.
 *
 * ONE LOCK, THE RUN ITSELF. The caller presents the signed run token the server wrote to the
 * computer for this run. It names the run, the person and the Bot, is signed with the deployment's
 * key, and is refused once the run ends. `COMPUTER_TOKEN` is deliberately NOT part of this route:
 * a command's environment does not carry it (it is the computer's master key, opening `/exec`, the
 * browser's logins and the secrets), and requiring it made `gh` fail with an empty bearer. The run
 * token is a 256-bit HMAC-signed bearer, short-lived and renewed per command; the route is kept
 * internal at the proxy so it is not reachable from the public internet.
 *
 * Only the person named by the run token's grant is read through `githubTokenFor`, the same refresh
 * the #222 tools use.
 *
 * It answers the token as text (the wrapper writes it straight into `GH_TOKEN`), never as JSON and
 * never in an error. The only trail is `github.token.issued` with who, Bot and run — no value, no
 * login, no header.
 */
export function createGithubTokenRoutes(deps: {
  runTokens: Pick<RunTokens, "verify">;
  tokenFor: (userId: string) => Promise<{ accessToken: string } | null>;
  audit?: AuditStore;
  /**
   * Whether every person's Bots share one computer. REQUIRED, and anything but the literal
   * `false` is treated as shared: a caller that forgets the flag must refuse, not silently turn
   * the shared-computer lock off.
   */
  sharedComputer: boolean;
  /** Whether the company has one person; absent or failing means "not alone". */
  companyHasOnePerson?: () => Promise<boolean>;
}): Hono {
  const routes = new Hono();

  routes.post("/github-token", async (context) => {
    const offered = context.req.header("x-turno-run-token");
    const grant = offered ? deps.runTokens.verify(offered) : null;
    if (!grant) return context.text("This run is no longer active.", 401);

    /*
     * THE ONE CASE THIS DOOR CANNOT MAKE SAFE. On a shared computer every run is the same Unix
     * user, so one person's run can read another's 0600 token file and present that run token here.
     * The run token names the person, but it cannot prove which process is holding it. With more
     * than one person in the company, the honest answer is to issue no GitHub token at all on that
     * computer; a computer per person (COMPUTER_SUPERVISOR_URL) is the supported path.
     *
     * `companyHasOnePerson` is the same criterion the CEO set for sharing a subscription (#204,
     * #231) and it fails closed: a read that cannot tell answers "not alone", so this refuses. The
     * check runs only when the provider says the computer is shared, so an isolated computer and a
     * one-person company behave exactly as they did.
     */
    if (deps.sharedComputer !== false) {
      let alone = false;
      try {
        alone = (await deps.companyHasOnePerson?.()) === true;
      } catch {
        alone = false;
      }
      if (!alone)
        return context.text(
          "Este é um computador compartilhado e a empresa tem mais de uma pessoa, então o token do GitHub não é entregue aqui. Peça ao administrador um computador por pessoa (COMPUTER_SUPERVISOR_URL) ou use uma conta GitHub vinculada em um computador isolado.",
          409,
        );
    }

    let token: { accessToken: string } | null;
    try {
      token = await deps.tokenFor(grant.userId);
    } catch (error) {
      if (error instanceof GithubUseError)
        return context.text(error.message, 404);
      return context.text("The GitHub token could not be read.", 500);
    }
    if (!token)
      return context.text(
        "This person has not connected GitHub to Turno.",
        404,
      );

    if (deps.audit)
      await recordAuditEvent(deps.audit, {
        eventType: "github.token.issued",
        targetType: "agent",
        targetId: grant.agentId,
        actorUserId: grant.userId,
        initiator: { kind: "deployment" },
        payload: { runId: grant.runId },
      });

    return new Response(token.accessToken, {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  });

  return routes;
}
