import { currentEdition } from "../edition";
import type { OAuthClient } from "./plugin-store/model";

/**
 * Turno's built-in Google Desktop OAuth client for the personal edition (#809).
 *
 * Used automatically in the personal edition when no custom OAuth client has been stored for a
 * Google app. In the team edition, an administrator must register their own Google OAuth client;
 * Turno never falls back to this client there.
 *
 * `TURNO_GOOGLE_CLIENT_SECRET` is intentionally left empty here and filled by integration/release
 * builds (or overridden via the `TURNO_GOOGLE_OAUTH_CLIENT_SECRET` environment variable). It must
 * never be sent to the browser, written to logs, or stored in plaintext in the database.
 */
const TURNO_GOOGLE_CLIENT_ID =
  "1061881132196-fbhpj2h530qckjib31ug2uknh66tk0hb.apps.googleusercontent.com";

// Filled during integration/release; can also be supplied via TURNO_GOOGLE_OAUTH_CLIENT_SECRET.
const TURNO_GOOGLE_CLIENT_SECRET = "";

/**
 * Approved read-only Google scopes per catalogue app. No write scopes are requested here.
 */
const GOOGLE_APP_SCOPES: Readonly<Record<string, string>> = {
  "gmail-mcp": "https://www.googleapis.com/auth/gmail.readonly",
  "google-calendar": "https://www.googleapis.com/auth/calendar.readonly",
  "google-drive": "https://www.googleapis.com/auth/drive.readonly",
  "google-sheets": "https://www.googleapis.com/auth/spreadsheets.readonly",
};

/** The three Google apps offered together during onboarding. */
const GOOGLE_ONBOARDING_APPS = [
  "gmail-mcp",
  "google-calendar",
  "google-drive",
] as const;

/** Identity scopes requested alongside Google app scopes so Turno can show "Connected as <email>". */
const GOOGLE_IDENTITY_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
] as const;

export function isGoogleOAuthApp(serverId: string): boolean {
  return Object.hasOwn(GOOGLE_APP_SCOPES, serverId);
}

/**
 * Returns Turno's built-in Google OAuth client in the personal edition, or `null` in the team
 * edition or for non-Google apps.
 */
export function builtinGoogleOAuthClient(serverId: string): OAuthClient | null {
  if (currentEdition() !== "personal") return null;
  if (!isGoogleOAuthApp(serverId)) return null;
  const envSecret = process.env.TURNO_GOOGLE_OAUTH_CLIENT_SECRET?.trim() ?? "";
  return {
    clientId: TURNO_GOOGLE_CLIENT_ID,
    clientSecret: envSecret || TURNO_GOOGLE_CLIENT_SECRET,
  };
}

/**
 * The Google apps covered by a single combined Google consent starting from `primaryServerId`.
 * Connecting any onboarding Google app covers Gmail, Calendar, and Drive in one consent;
 * connecting Google Sheets also includes Sheets.
 */
function googleBundleApps(primaryServerId: string): string[] {
  if (!isGoogleOAuthApp(primaryServerId)) return [primaryServerId];
  /*
   * Only the personal edition bundles. In the team edition one person's consent must not add
   * Gmail, Calendar or Drive to a shared workspace that an administrator never enabled, so the
   * flow there asks for the one app (plus identity) and records only that app.
   */
  if (currentEdition() !== "personal") return [primaryServerId];
  const apps: string[] = [...GOOGLE_ONBOARDING_APPS];
  if (!apps.includes(primaryServerId)) {
    apps.push(primaryServerId);
  }
  return apps;
}

/**
 * Combined read-only scopes for a single Google consent flow starting from `primaryServerId`.
 */
export function combinedGoogleScopes(primaryServerId: string): string[] {
  const scopes: string[] = [];
  for (const app of googleBundleApps(primaryServerId)) {
    const scope = GOOGLE_APP_SCOPES[app];
    if (scope && !scopes.includes(scope)) scopes.push(scope);
  }
  for (const identityScope of GOOGLE_IDENTITY_SCOPES) {
    if (!scopes.includes(identityScope)) scopes.push(identityScope);
  }
  return scopes;
}

/**
 * Partition the bundled Google apps into those whose required read-only scope was granted by the
 * user on Google's consent screen and those whose scope was unchecked/denied.
 */
export function partitionGoogleGrantedApps(
  primaryServerId: string,
  grantedScope: string,
): { granted: string[]; denied: string[] } {
  if (!isGoogleOAuthApp(primaryServerId)) {
    return { granted: [primaryServerId], denied: [] };
  }
  const tokens = grantedScope
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);

  // Preserve compatibility with synthetic non-Google test scopes (e.g. "read") that do not use
  // Google scope URIs or OpenID scopes.
  const looksLikeGoogleScopes =
    tokens.length === 0 ||
    tokens.some(
      (token) =>
        token.startsWith("https://www.googleapis.com/auth/") ||
        token === "openid" ||
        token === "email",
    );
  if (!looksLikeGoogleScopes) {
    return { granted: [primaryServerId], denied: [] };
  }

  const grantedSet = new Set(tokens);
  const granted: string[] = [];
  const denied: string[] = [];
  for (const app of googleBundleApps(primaryServerId)) {
    const required = GOOGLE_APP_SCOPES[app];
    if (required && grantedSet.has(required)) {
      granted.push(app);
    } else {
      denied.push(app);
    }
  }
  return { granted, denied };
}
