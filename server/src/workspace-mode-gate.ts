import type { MiddlewareHandler } from "hono";
import type { Edition } from "./edition";
import type { WorkspaceModeStore } from "./workspace-mode";

const COMPANY_PREFIXES = [
  "/api/admin/people",
  "/api/invitations",
  "/api/admin/identity-providers",
  "/api/admin/model-accounts",
  "/api/auth/sso",
  "/api/auth/sign-in/sso",
  "/api/auth/scim",
  "/api/admin/enterprise/settings/ssoRequired",
  "/api/delivery/slack",
  "/api/delivery/teams",
  "/api/delivery/opentag",
  "/api/delivery/admin",
  "/api/delivery/whatsapp-cloud",
];

/**
 * Routes on one channel account. The account's own mode decides: a company account is refused in
 * Solo, a personal one is not. Matched on the raw path and decoded the way the handler decodes it.
 */
const ACCOUNT_PATHS = [
  /^\/api\/delivery\/accounts\/([^/]+)(?:\/risk-accept|\/templates)?$/,
  /^\/api\/delivery\/telegram\/([^/]+)\/check$/,
];

export type AccountModeOf = (
  accountId: string,
) => Promise<"personal" | "company" | null>;

function within(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function accountIdOf(path: string): string | null {
  for (const pattern of ACCOUNT_PATHS) {
    const match = path.match(pattern);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  return null;
}

/** HTTP portion only: background delivery and provisioned profiles require their own guards. */
export function createWorkspaceModeGate(
  edition: Edition,
  store: Pick<WorkspaceModeStore, "get">,
  accountModeOf?: AccountModeOf,
): MiddlewareHandler {
  return async (context, next) => {
    // Preserve the existing, independent desktop edition policy.
    if (edition === "personal") return next();
    const path = context.req.path;
    const method = context.req.method;
    let needsCompany = COMPANY_PREFIXES.some((prefix) => within(path, prefix));
    const bodyScoped =
      (method === "PUT" && path === "/api/admin/enterprise/capabilities") ||
      (method === "PUT" && path === "/api/admin/enterprise/network") ||
      (method === "POST" &&
        [
          "/api/delivery/whatsapp/personal/start",
          "/api/delivery/telegram/connect",
        ].includes(path));
    if (bodyScoped) {
      const body = (await context.req.raw
        .clone()
        .json()
        .catch(() => null)) as Record<string, unknown> | null;
      needsCompany ||= body?.scopeKind === "group" || body?.mode === "company";
    }
    if (
      method === "DELETE" &&
      path.startsWith("/api/admin/enterprise/network/group")
    )
      needsCompany = true;
    const accountId = accountModeOf ? accountIdOf(path) : null;
    if (!needsCompany && accountId !== null && accountModeOf) {
      try {
        needsCompany = (await accountModeOf(accountId)) === "company";
      } catch {
        return context.json({ error: "workspace_mode_unavailable" }, 503);
      }
    }
    if (!needsCompany) return next();
    try {
      if ((await store.get()) === "solo")
        return context.json({ error: "workspace_mode_company_required" }, 403);
    } catch {
      return context.json({ error: "workspace_mode_unavailable" }, 503);
    }
    await next();
  };
}
