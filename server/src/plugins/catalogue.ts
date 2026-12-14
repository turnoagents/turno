/**
 * The catalogue of MCP servers this deployment will talk to, and the rule that decides admissibility.
 *
 * First-party only, and the list is frozen in code. A remote MCP server is a piece of somebody
 * else's software that our Bots hand credentials to and take instructions from, so "which servers"
 * is a decision to make once, in review, rather than one to leave to whoever is typing a URL into an
 * admin page at the time. Only servers the vendor themselves maintains are here. A community server
 * that wraps the same API is not equivalent: it is an extra party in the trust path with none of the
 * accountability, and the answer for a vendor without an official server is to wait for one.
 *
 * Every host and path here comes from the vendor's published documentation. They are pinned rather
 * than discovered, because a URL this deployment will hand a credential to is a reviewed source
 * contract.
 *
 * Admissibility is fail-closed and checked against the pinned host, never against what a caller
 * supplied. A URL that does not exactly match a pinned host, or match one anchored per-instance
 * pattern, is refused. This is the control that stops "add an MCP server" from being a request
 * forgery primitive pointed at the deployment's own network.
 */

import {
  type ResearchRole,
  researchRoleOfTool,
} from "@openbot/shared/research";
/**
 * How a server is authenticated, and whose credential does it.
 *
 * The OAuth addresses are pinned here beside the MCP host, for the same reason and with the same
 * rule: they come from the vendor's published documentation and are never taken from a caller.
 * These are where this deployment sends a person's authorization code and receives the refresh
 * token that stands in for their access, so they are a reviewed source contract too.
 */
// The one place browsing and this check agree on: the addresses that hold the deployment's own
// cloud credentials. `target.ts` imports nothing itself, so asking it here adds no dependency.
import { isNeverAllowedHostname } from "../computer/target";
// `edition.ts` imports only types, so asking it which edition is running adds no cycle.
import { currentEdition } from "../edition";
import {
  type HostResolver,
  isLocalHttpHost,
  LOCAL_HTTP_PUBLIC_ANSWER_REFUSAL,
  resolvePublicHost,
} from "../network/public-host";

export { LOCAL_HTTP_PUBLIC_ANSWER_REFUSAL };

// Type-only, so naming the transport here creates no import cycle with the registry that resolves it.
import type { CuratedTransportKind } from "./transport";

export type CatalogueAuth =
  /** Answers without any credential at all. */
  | { kind: "none" }
  /** One token, held by the deployment, used for everybody. */
  | {
      kind: "deployment-bearer";
      /**
       * The header the token travels in. Absent means `Authorization`, as a Bearer token unless the
       * token names its own scheme. A vendor that reads its key from a header of its own, as Exa
       * reads `x-api-key`, names it here, and the token is sent in it exactly as stored.
       */
      header?: string;
    }
  /**
   * First-party and in-process. There is no credential, because there is nothing to authenticate
   * to: the call runs against this deployment's own tables, as the person whose turn it is.
   */
  | { kind: "builtin" }
  /**
   * The asker's own grant. The deployment registers an OAuth client; each person consents once and
   * the call runs on their token, so the vendor decides what comes back.
   */
  | {
      kind: "user-oauth";
      authorizationUrl: string;
      tokenUrl: string;
      /** Where a disconnect can be sent when the vendor publishes a revocation endpoint. */
      revokeUrl?: string;
      /** The vendor's own page for managing this grant when no revocation endpoint is available. */
      manageAccessUrl?: string;
      /**
       * What to ask a person to consent to. Narrow on purpose: a scope granted by everybody who
       * connects and used by nothing is a permission nobody remembers agreeing to. Empty for a
       * vendor whose consent screen itself is the scoping (Notion), where scope strings would
       * assert a control that does not exist.
       */
      scopes: readonly string[];
      /**
       * How the deployment gets its OAuth client. Absent means an administrator registers one at
       * the vendor and pastes it in. `dynamic` means the deployment registers ITSELF (RFC 7591)
       * on first connect — no admin step, no client secret; PKCE carries the proof instead.
       */
      clientRegistration?: "dynamic";
      /** The RFC 7591 endpoint. Pinned https, required when `clientRegistration` is `dynamic`. */
      registrationUrl?: string;
      /** How a confidential client authenticates at the token endpoint. */
      tokenAuthMethod?: "client_secret_basic";
      /**
       * Vendor-specific consent-URL parameters. Google's offline/consent pair lives HERE rather
       * than in `authorizationUrlFor`, so one vendor's requirements are never sent to another —
       * an unknown parameter is a thing a strict vendor may refuse the whole request over.
       */
      authorizationParams?: Readonly<Record<string, string>>;
    };

export type CatalogueEntry = {
  /** Stable slug. Prefixes every tool name, so tools from two servers can never collide. */
  key: string;
  title: string;
  vendor: string;
  summary: string;
  /**
   * Who builds it, as the app page's Information says. Absent means the vendor itself.
   */
  developer?: string;
  /** The vendor's product page, opened from the app page. */
  websiteUrl?: string;
  /** The vendor's privacy policy. */
  privacyUrl?: string;
  /** The vendor's terms of service. */
  termsUrl?: string;
  /**
   * A paragraph for the app page, in our words. The summary above stays the one-line tagline.
   */
  description?: string;
  /** The version of this connector, as the app page shows it. */
  version?: string;
  /**
   * Where an administrator creates the OAuth client this entry needs. Falls back to docsUrl.
   */
  clientSetupUrl?: string;
  /**
   * Three example requests for the app page. English source keys, translated in pt-BR.json like
   * every other label.
   */
  examplePrompts?: readonly string[];
  /**
   * The group this connector sits in on the Connections screen. English source text, translated in
   * app/src/i18n/locales/pt-BR.json like `summary`. Absent on the entries from before batch one.
   */
  category?: string;
  /**
   * True while the connection has never been exercised with an account: the consent screen and the
   * tools were read, not used. A write through it always asks first (see {@link requiresApprovalFor}).
   * Absent once somebody has connected it and reviewed it.
   */
  untested?: true;
  /**
   * The summary the personal edition shows, where the summary above is written for a team ("of
   * whoever is asking", "this deployment's key"). The personal edition has one person, so it says
   * "your". Absent where the summary already reads right for one person. See {@link summaryFor}.
   */
  personalSummary?: string;
  /**
   * The one host this server lives on. Null for a vendor that gives every customer their own
   * hostname, where {@link CatalogueEntry.hostPattern} decides instead.
   */
  host: string | null;
  /**
   * Anchored pattern for a per-instance vendor. Only consulted when `host` is null, and written
   * anchored at both ends so it cannot match a host that merely ends in the vendor's domain.
   */
  hostPattern?: string;
  /** The path the MCP endpoint is served at. Frozen here, never taken from a caller. */
  path: string;
  /**
   * Whose credential this server is reached with.
   *
   * This used to be `needsCredential: boolean`, which said that a credential was required and not
   * whose it was. That is the one thing about a connector worth being unambiguous about: a reader
   * who has to guess guesses the deployment's, and a deployment-wide credential pointed at a
   * per-person system means everybody's question is answered from what one account can see. So the
   * shape names it, and every entry states it.
   *
   * `deployment-bearer` is a token an administrator holds on behalf of everybody. `user-oauth` is
   * the person's own grant, where the deployment holds only the OAuth client and each person
   * consents for themselves. `builtin` is neither: there is nothing to authenticate to, because the
   * call runs in this process against this deployment's own tables as the person whose turn it is.
   */
  auth: CatalogueAuth;
  /**
   * The tools this vendor's server exposes that change something.
   *
   * Kept so the policy can be written about effect rather than about tool names a rule author would
   * have to look up. Known-incomplete for some vendors, which is why {@link classifyTool} treats an
   * unknown tool as a write rather than as a read: a tool the server never advertised, so nothing
   * here could have named it, is safe to over-scrutinize as a write. The opposite direction is the
   * one that matters for this list: a tool the server DOES advertise but that is missing from here
   * classifies as a read unless the vendor itself recorded an effect for it, so for a vendor that
   * records nothing — which is every one here today — an incomplete list is the failure mode rather
   * than a safe default, and this list has to lean over-inclusive.
   *
   * Nothing outside review can shorten it, either. A name this list holds is a write no matter what
   * a vendor recorded for that action, because this list is what a person read and the recorded
   * effect is whatever was last written into an unconstrained column.
   */
  writeTools: readonly string[];
  /**
   * Which protocol reaches this vendor. Absent means MCP, which is what every entry was.
   *
   * A field rather than an inference, because the answer is not derivable from the host: Google
   * serves Drive over both an MCP endpoint and an ordinary REST API, and which one this deployment
   * uses is a decision about availability and risk rather than a property of the vendor. Naming it
   * here keeps that decision beside the host it applies to, and makes reversing it a one-line diff.
   *
   * NOT EVERY KIND, and the narrowing is the point: see {@link CuratedTransportKind}. The broker's
   * transport is reached from a row's provenance and its url, never from an entry, and an entry
   * naming it resolves to a Composio dial with no app and no brokered gate.
   */
  transport?: CuratedTransportKind;
  /**
   * The only tools on this server that read, when the vendor's list is too long or moves too fast
   * for {@link CatalogueEntry.writeTools} to be trusted complete.
   *
   * With it, every advertised tool NOT named here is a write. Firecrawl is why: it publishes tool
   * families (`firecrawl_monitor_*`) rather than names, a write list can only hold names, and a
   * monitor deletion nobody listed would otherwise classify as a read.
   */
  readTools?: readonly string[];
  /**
   * Whether every scope this entry asks a person for is read-only.
   *
   * Read off the vendor's own scope names at review time rather than inferred from the string at
   * runtime: `read:user`, `design:meta:read`, `bling:read` and Google's `*.readonly` are four
   * spellings of one promise, and an inference here would be a fifth. With it set, a tool that
   * changes something is refused before it reaches the vendor, and the app's tool list says why —
   * see `readOnlyScopeRefusal` in `plugin-store/calls.ts`. A connector that later asks for write
   * scopes removes the flag in the same diff that widens the consent screen.
   */
  readOnly?: boolean;
  docsUrl: string;
};

/** The research role a granted `serverId/toolName` ref plays, or null when it plays none. */
export function researchRoleFor(ref: string): ResearchRole | null {
  // A tool without a ref plays no role. Bot instructions are built from this, so it never throws.
  if (typeof ref !== "string") return null;
  const slash = ref.indexOf("/");
  if (slash <= 0) return null;
  return researchRoleOfTool(ref.slice(0, slash), ref.slice(slash + 1));
}

/** Exa's research and multi-step agent tools spend credits, so only the three that read are reads. */
const EXA_READ_TOOLS = Object.freeze([
  "web_search_exa",
  "web_fetch_exa",
  "web_search_advanced_exa",
]);

/** Crawls, agents, browser sessions and feedback start work or change state at Firecrawl. */
const FIRECRAWL_WRITE_TOOLS = Object.freeze([
  "firecrawl_crawl",
  "firecrawl_agent",
  "firecrawl_interact",
  "firecrawl_interact_stop",
  "firecrawl_feedback",
  "firecrawl_search_feedback",
]);

const FIRECRAWL_READ_TOOLS = Object.freeze([
  "firecrawl_search",
  "firecrawl_scrape",
  "firecrawl_map",
  "firecrawl_parse",
]);

/**
 * Grown in reviewed batches. Batch one (12/11/2026, approved by the CEO) adds the apps small businesses
 * use most. Each is the vendor's own server, probed without a login first (scripts/catalogo), and it is
 * marked "OAuth não testado" until somebody connects it with an account: its consent screen and tools
 * have been read, not exercised. Its writes ask before they run (see requiresApprovalFor).
 *
 * Box, Slack, Salesforce and ServiceNow were here and were removed: each was a reviewed source contract
 * for a vendor nobody had connected. Batch one accepts that untried risk on purpose, with the write
 * approval above, so an untried connector is no longer by itself a reason to refuse one. Atlassian was
 * removed the same way and is back in batch one. Re-adding any of the four is a review of that vendor
 * rather than a revert.
 *
 * `deployment-bearer` therefore has no entry using it. The shape stays because the call path still
 * needs it: a server an administrator added by URL has no catalogue entry at all, and that is the
 * branch it falls into.
 *
 * Routines is the first entry here that is not a remote vendor at all — no host to dial, nothing
 * outside this process to trust. It is in the catalogue so its tools reach a Bot the same way every
 * other app's do, as grants. Unlike every other entry it is always on: the server adds it at startup
 * and gives every Bot all of its tools. See `personal-defaults.ts`.
 */
export const CATALOGUE: readonly CatalogueEntry[] = Object.freeze([
  {
    key: "github-mcp",
    title: "GitHub",
    vendor: "GitHub",
    summary: "Work with your repositories.",
    category: "Development",
    developer: "GitHub",
    description:
      "Reads repositories, issues and pull requests in the GitHub account you authorize.",
    version: "1.0.0",
    websiteUrl: "https://github.com",
    privacyUrl:
      "https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement",
    termsUrl:
      "https://docs.github.com/en/site-policy/github-terms/github-terms-of-service",
    examplePrompts: Object.freeze([
      "What pull requests are waiting for my review?",
      "Summarize the open issues in this repository.",
      "Find the last change to the login flow and explain it.",
    ]),
    host: "https://api.githubcopilot.com",
    path: "/mcp/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://github.com/login/oauth/authorize",
      tokenUrl: "https://github.com/login/oauth/access_token",
      manageAccessUrl: "https://github.com/settings/applications",
      scopes: Object.freeze(["read:user"]),
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    readOnly: true,
    docsUrl:
      "https://github.com/github/github-mcp-server/blob/main/docs/host-integration.md",
  },
  {
    key: "bling",
    title: "Bling",
    vendor: "Bling",
    summary: "Access your business data.",
    category: "Sales and CRM",
    developer: "Bling",
    description: "Reads orders, products and contacts in your Bling account.",
    version: "1.0.0",
    websiteUrl: "https://www.bling.com.br",
    privacyUrl: "https://www.bling.com.br/politica-de-privacidade",
    termsUrl: "https://www.bling.com.br/termos-e-condicoes-da-plataforma-bling",
    examplePrompts: Object.freeze([
      "Summarize my latest orders.",
      "Which products are low in stock?",
      "Find the invoice for this customer.",
    ]),
    host: "https://mcp.bling.com.br",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.bling.com.br/authorize",
      tokenUrl: "https://mcp.bling.com.br/token",
      scopes: Object.freeze(["bling:read"]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.bling.com.br/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    readOnly: true,
    docsUrl: "https://developer.bling.com.br/mcp-server",
  },
  {
    key: "hubspot",
    title: "HubSpot",
    vendor: "HubSpot",
    summary: "Access your customer records.",
    category: "Sales and CRM",
    developer: "HubSpot",
    description: "Reads contacts, companies and deals in your HubSpot account.",
    version: "1.0.0",
    websiteUrl: "https://www.hubspot.com",
    privacyUrl: "https://legal.hubspot.com/privacy-policy",
    termsUrl: "https://legal.hubspot.com/terms-of-service",
    examplePrompts: Object.freeze([
      "Summarize my open deals by stage.",
      "Which contacts have not been contacted in two weeks?",
      "Log a note on the Acme deal with the points from today's call.",
    ]),
    host: "https://mcp.hubspot.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.hubspot.com/oauth/authorize/user",
      tokenUrl: "https://mcp.hubspot.com/oauth/v3/token",
      scopes: Object.freeze([]),
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    readOnly: true,
    docsUrl:
      "https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server",
  },
  {
    key: "canva",
    title: "Canva",
    vendor: "Canva",
    summary: "Access your designs.",
    category: "Design",
    developer: "Canva",
    description:
      "Reads the designs in your Canva account so an agent can find and describe your work.",
    version: "1.0.0",
    websiteUrl: "https://www.canva.com",
    privacyUrl: "https://www.canva.com/policies/privacy-policy/",
    termsUrl: "https://www.canva.com/policies/terms-of-use/",
    examplePrompts: Object.freeze([
      "Show me my most recently edited design.",
      "Find the launch poster and describe what is on it.",
      "List the designs I changed this week.",
    ]),
    host: "https://api.canva.com",
    path: "/connect/v1/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://www.canva.com/api/oauth/authorize",
      tokenUrl: "https://api.canva.com/auth/v1/oauth/token",
      tokenAuthMethod: "client_secret_basic",
      scopes: Object.freeze(["design:meta:read"]),
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    readOnly: true,
    docsUrl:
      "https://www.canva.dev/docs/apps/quickstart/?app-surface=Canva+for+your+platform",
  },
  {
    key: "linear",
    title: "Linear",
    vendor: "Linear",
    summary: "Manage projects and tasks.",
    category: "Development",
    developer: "Linear",
    description: "Reads issues, projects and cycles in your Linear workspace.",
    version: "1.0.0",
    websiteUrl: "https://linear.app",
    privacyUrl: "https://linear.app/privacy",
    termsUrl: "https://linear.app/terms",
    examplePrompts: Object.freeze([
      "What is assigned to me this week?",
      "Triage the backlog: what is stale, blocked, or missing an owner?",
      "File an issue for the crash in the sync queue with reproduction steps.",
    ]),
    host: "https://mcp.linear.app",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.linear.app/authorize",
      tokenUrl: "https://mcp.linear.app/token",
      scopes: Object.freeze(["read"]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.linear.app/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    readOnly: true,
    docsUrl: "https://linear.app/docs/mcp",
  },
  {
    key: "monday",
    title: "monday.com",
    vendor: "monday.com",
    summary: "Manage boards and tasks.",
    category: "Tasks and projects",
    developer: "monday.com",
    description: "Reads boards and items in your monday.com account.",
    version: "1.0.0",
    websiteUrl: "https://monday.com",
    privacyUrl: "https://monday.com/l/privacy/privacy-policy/",
    termsUrl: "https://monday.com/l/legal/tos/",
    examplePrompts: Object.freeze([
      "What items are assigned to me and due this week?",
      "Which items on the product roadmap board are stuck?",
      "Create an item on the marketing board for the newsletter launch with a due date of Friday.",
    ]),
    host: "https://mcp.monday.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://auth.monday.com/oauth2/authorize",
      tokenUrl: "https://auth.monday.com/oauth_ms/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://auth.monday.com/oauth_ms/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    readOnly: true,
    docsUrl:
      "https://developer.monday.com/api-reference/docs/mcp-dynamic-client-registration",
  },
  {
    key: "pipedrive",
    title: "Pipedrive",
    vendor: "Pipedrive",
    summary: "Manage your sales pipeline.",
    category: "Sales and CRM",
    developer: "Pipedrive",
    description:
      "Reads deals, contacts and activities in your Pipedrive account.",
    version: "1.0.0",
    websiteUrl: "https://www.pipedrive.com",
    privacyUrl: "https://www.pipedrive.com/en/privacy",
    termsUrl: "https://www.pipedrive.com/en/terms-of-service",
    examplePrompts: Object.freeze([
      "Summarize my open deals by stage and value.",
      "Which deals have had no activity in the last two weeks?",
      "Add a follow-up call activity for the Acme deal next Monday.",
    ]),
    host: "https://mcp.pipedrive.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://oauth.pipedrive.com/oauth/authorize",
      tokenUrl: "https://oauth.pipedrive.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://oauth.pipedrive.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    readOnly: true,
    docsUrl: "https://support.pipedrive.com/en/article/mcp-claude",
  },
  {
    key: "gmail-mcp",
    title: "Gmail",
    vendor: "Google",
    summary: "Read your email.",
    category: "Email, calendar and meetings",
    developer: "Google",
    description:
      "Reads your mailbox to find, summarize and organize messages, always with your own Google account.",
    version: "1.0.0",
    websiteUrl: "https://workspace.google.com/products/gmail/",
    privacyUrl: "https://policies.google.com/privacy",
    termsUrl: "https://policies.google.com/terms",
    clientSetupUrl: "https://support.google.com/cloud/answer/6158849?hl=pt-BR",
    examplePrompts: Object.freeze([
      "Summarize the unread messages from my team today.",
      "Find the thread about the contract renewal and list the open questions.",
      "Draft a reply to the last message from the customer.",
    ]),
    host: "https://gmailmcp.googleapis.com",
    path: "/mcp/v1",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      revokeUrl: "https://oauth2.googleapis.com/revoke",
      manageAccessUrl: "https://myaccount.google.com/permissions",
      scopes: Object.freeze(["https://www.googleapis.com/auth/gmail.readonly"]),
      authorizationParams: { access_type: "offline", prompt: "consent" },
    },
    writeTools: Object.freeze([
      "create_draft",
      "label_message",
      "label_thread",
      "unlabel_message",
      "unlabel_thread",
    ]),
    readTools: Object.freeze([
      "get_message",
      "get_thread",
      "list_drafts",
      "list_labels",
      "search_threads",
    ]),
    readOnly: true,
    docsUrl:
      "https://developers.google.com/workspace/guides/configure-mcp-servers",
  },
  {
    key: "google-calendar",
    title: "Google Calendar",
    vendor: "Google",
    summary: "Read your calendar.",
    category: "Email, calendar and meetings",
    developer: "Google",
    description:
      "Reads your calendars and events so an agent can answer what is scheduled and when you are free.",
    version: "1.0.0",
    websiteUrl: "https://calendar.google.com",
    privacyUrl: "https://policies.google.com/privacy",
    termsUrl: "https://policies.google.com/terms",
    clientSetupUrl: "https://support.google.com/cloud/answer/6158849?hl=pt-BR",
    examplePrompts: Object.freeze([
      "What meetings do I have tomorrow?",
      "Find a 30-minute slot for a call this week.",
      "Summarize the agenda of my next meeting.",
    ]),
    host: "https://calendarmcp.googleapis.com",
    path: "/mcp/v1",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      revokeUrl: "https://oauth2.googleapis.com/revoke",
      manageAccessUrl: "https://myaccount.google.com/permissions",
      scopes: Object.freeze([
        "https://www.googleapis.com/auth/calendar.readonly",
      ]),
      authorizationParams: { access_type: "offline", prompt: "consent" },
    },
    writeTools: Object.freeze([
      "create_event",
      "delete_event",
      "respond_to_event",
      "update_event",
    ]),
    readTools: Object.freeze([
      "get_event",
      "list_calendars",
      "list_events",
      "search_events",
      "suggest_time",
    ]),
    readOnly: true,
    docsUrl:
      "https://developers.google.com/workspace/guides/configure-mcp-servers",
  },
  {
    key: "google-sheets",
    title: "Google Sheets",
    vendor: "Google",
    summary: "Read your spreadsheets.",
    category: "Documents and knowledge",
    developer: "Google",
    description:
      "Reads spreadsheets in your Google account, including values and formulas, without changing them.",
    version: "1.0.0",
    websiteUrl: "https://workspace.google.com/products/sheets/",
    privacyUrl: "https://policies.google.com/privacy",
    termsUrl: "https://policies.google.com/terms",
    clientSetupUrl: "https://support.google.com/cloud/answer/6158849?hl=pt-BR",
    examplePrompts: Object.freeze([
      "Summarize the numbers in my budget spreadsheet.",
      "Find last month's sales tab and compare it to the previous month.",
      "List the rows in the launch tracker that are still missing an owner.",
    ]),
    host: "https://sheetsmcp.googleapis.com",
    path: "/mcp/v1",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      revokeUrl: "https://oauth2.googleapis.com/revoke",
      manageAccessUrl: "https://myaccount.google.com/permissions",
      scopes: Object.freeze([
        "https://www.googleapis.com/auth/spreadsheets.readonly",
      ]),
      authorizationParams: { access_type: "offline", prompt: "consent" },
    },
    writeTools: Object.freeze([
      "insert_dimension",
      "update_formulas",
      "update_spreadsheet",
      "update_values",
    ]),
    readTools: Object.freeze(["get_spreadsheet", "get_values"]),
    readOnly: true,
    docsUrl:
      "https://developers.google.com/workspace/guides/configure-mcp-servers",
  },
  {
    key: "parallel",
    title: "Parallel Search",
    vendor: "Parallel",
    summary:
      "Public-web search and source extraction. Free anonymous access for light use.",
    host: "https://search.parallel.ai",
    path: "/mcp",
    auth: { kind: "none" },
    writeTools: Object.freeze([]),
    docsUrl: "https://docs.parallel.ai/integrations/mcp/search-mcp",
  },
  {
    key: "parallel-authenticated",
    title: "Parallel Search (API key)",
    vendor: "Parallel",
    summary:
      "Public-web search and extraction using this deployment's Parallel API key.",
    personalSummary:
      "Public-web search and extraction using your Parallel API key.",
    host: "https://search.parallel.ai",
    path: "/mcp",
    auth: { kind: "deployment-bearer" },
    writeTools: Object.freeze([]),
    docsUrl: "https://docs.parallel.ai/integrations/mcp/search-mcp",
  },
  {
    key: "exa",
    title: "Exa Search",
    vendor: "Exa",
    summary:
      "Public-web search and page reading. Free rate-limited access without a key.",
    host: "https://mcp.exa.ai",
    path: "/mcp",
    auth: { kind: "none" },
    writeTools: Object.freeze([]),
    readTools: EXA_READ_TOOLS,
    docsUrl: "https://exa.ai/docs/reference/exa-mcp",
  },
  {
    key: "exa-authenticated",
    title: "Exa Search (API key)",
    vendor: "Exa",
    summary:
      "Public-web search and page reading using this deployment's Exa API key.",
    personalSummary:
      "Public-web search and page reading using your Exa API key.",
    host: "https://mcp.exa.ai",
    path: "/mcp",
    // Exa reads its key from `x-api-key`, not from `Authorization`.
    auth: { kind: "deployment-bearer", header: "x-api-key" },
    writeTools: Object.freeze([]),
    readTools: EXA_READ_TOOLS,
    docsUrl: "https://exa.ai/docs/reference/exa-mcp",
  },
  {
    key: "firecrawl",
    title: "Firecrawl",
    vendor: "Firecrawl",
    summary:
      "Public-web search and page scraping. Free access without a key offers search, scrape and parse.",
    host: "https://mcp.firecrawl.dev",
    path: "/v2/mcp",
    auth: { kind: "none" },
    writeTools: FIRECRAWL_WRITE_TOOLS,
    readTools: FIRECRAWL_READ_TOOLS,
    docsUrl: "https://docs.firecrawl.dev/mcp-server",
  },
  {
    key: "firecrawl-authenticated",
    title: "Firecrawl (API key)",
    vendor: "Firecrawl",
    summary:
      "Public-web search and page scraping using this deployment's Firecrawl API key.",
    personalSummary:
      "Public-web search and page scraping using your Firecrawl API key.",
    host: "https://mcp.firecrawl.dev",
    path: "/v2/mcp",
    auth: { kind: "deployment-bearer" },
    writeTools: FIRECRAWL_WRITE_TOOLS,
    readTools: FIRECRAWL_READ_TOOLS,
    docsUrl: "https://docs.firecrawl.dev/mcp-server",
  },

  {
    key: "google-drive",
    title: "Google Drive",
    vendor: "Google",
    summary: "Files in the Drive of whoever is asking.",
    category: "Documents and knowledge",
    developer: "Google",
    description:
      "Finds and reads files in your Google Drive, respecting what your account can see.",
    version: "1.0.0",
    websiteUrl: "https://workspace.google.com/products/drive/",
    privacyUrl: "https://policies.google.com/privacy",
    termsUrl: "https://policies.google.com/terms",
    clientSetupUrl: "https://support.google.com/cloud/answer/6158849?hl=pt-BR",
    examplePrompts: Object.freeze([
      "Find the latest version of the Q3 report.",
      "Summarize the documents in my Contracts folder.",
      "List the files shared with me this week.",
    ]),
    personalSummary: "Files in your Drive.",
    /*
     * Google publishes one MCP server per Workspace product, each on its own host: Gmail, Docs,
     * Sheets, Slides, Calendar, Chat and People have their own. Drive is here because it is the one
     * a question about a document needs. Each of the others is a further entry, not a flag on this
     * one, so adding Gmail stays a reviewed decision about Gmail.
     */
    /*
     * The GA REST API, not `drivemcp.googleapis.com`.
     *
     * The MCP server was the original choice and is the better one on paper: vendor-maintained, no
     * Drive-specific code here at all. It is gated behind the Google Workspace Developer Preview
     * Program, and an unenrolled project is refused with `The caller does not have permission` —
     * which describes the project, not the credential, so every check available locally reports a
     * correct setup. Enrolment is a Workspace-account application with a stated turnaround of days.
     *
     * This host has been generally available since 2015. The MCP entry is one line away: set
     * `transport` back to `mcp` and restore the host and path above. Tool names match Google's MCP
     * server exactly, so grants survive the swap in either direction.
     */
    host: "https://www.googleapis.com",
    path: "/drive/v3",
    transport: "google-drive-rest",
    /*
     * The first vendor here that cannot be reached with a token an administrator pastes. Google
     * issues no such token: access is an authorization-code grant belonging to a person. That is
     * not a limitation to work around, it is the property this connector exists for — two people
     * asking the same question should get the answers their own accounts can see.
     */
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      revokeUrl: "https://oauth2.googleapis.com/revoke",
      // Read-only, because nothing in this slice writes to anybody's Drive.
      scopes: Object.freeze(["https://www.googleapis.com/auth/drive.readonly"]),
      /*
       * `offline` and `consent` are both load bearing FOR GOOGLE. Without `access_type=offline`
       * Google returns no refresh token; without `prompt=consent` a reconnect returns none either.
       * They are Google parameters, so they live on Google's entry.
       */
      authorizationParams: Object.freeze({
        access_type: "offline",
        prompt: "consent",
      }),
    },
    /*
     * Named writes even though the scope above makes Google refuse them.
     *
     * Belt and braces on purpose. The scope is what stops them; this list is what keeps a boundary
     * written about writes covering them, so widening the scope later cannot quietly turn a write
     * into something the policy engine has never heard of.
     */
    writeTools: Object.freeze(["create_file", "copy_file"]),
    /*
     * Every tool the REST adapter offers (`TOOLS` in google-drive-rest.ts), each of which only reads.
     * Named so a read is a reviewed one, which is what a task started from a check-in runs without
     * asking (`reviewedRead`), and so a tool added to the adapter later is a write until it is
     * listed here. Chat's answer for these four is the read it already was.
     */
    readTools: Object.freeze([
      "search_files",
      "list_recent_files",
      "get_file_metadata",
      "read_file_content",
    ]),
    docsUrl:
      "https://developers.google.com/workspace/guides/configure-mcp-servers",
  },
  {
    key: "notion",
    title: "Notion",
    vendor: "Notion",
    summary: "Pages and databases of whoever is asking.",
    category: "Documents and knowledge",
    developer: "Notion",
    description:
      "Searches pages and databases in your Notion workspace so an agent can answer from your notes.",
    version: "1.0.0",
    websiteUrl: "https://www.notion.so",
    privacyUrl: "https://www.notion.so/privacy",
    termsUrl: "https://www.notion.so/terms",
    examplePrompts: Object.freeze([
      "Find the current launch spec and summarize the open questions.",
      "Turn these bullets into a structured meeting note in my team space.",
      "Update the onboarding doc with the new release checklist.",
    ]),
    personalSummary: "Your pages and databases.",
    /*
     * The hosted MCP server Notion runs, on the default MCP transport — the first entry to use
     * it. Drive's REST adapter is a workaround for a preview-gated vendor; Notion's server is
     * generally available, so this entry is the shape the catalogue was designed for.
     */
    host: "https://mcp.notion.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      // From https://mcp.notion.com/.well-known/oauth-authorization-server, verified live.
      authorizationUrl: "https://mcp.notion.com/authorize",
      tokenUrl: "https://mcp.notion.com/token",
      // Notion's published revocation_endpoint IS its token endpoint — not a copy-paste mistake.
      revokeUrl: "https://mcp.notion.com/token",
      /*
       * Notion has no scope strings and no read-only scope: access is per-page, chosen on the
       * consent screen. `writeTools` below plus the action policy are the ENTIRE write barrier —
       * there is no vendor-side scope backing them up.
       */
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.notion.com/register",
    },
    /*
     * The writing tools as the hosted server advertised them when this entry was reviewed. Kept
     * beside the read list below because a name here is a write whatever the server's own labels
     * say about it, in chat and in a check-in alike.
     */
    writeTools: Object.freeze([
      "notion-convert-page-to-skill",
      "notion-create-attachment",
      "notion-create-comment",
      "notion-create-database",
      "notion-create-file-upload",
      "notion-create-folder",
      "notion-create-pages",
      "notion-create-view",
      "notion-duplicate-page",
      "notion-move-pages",
      "notion-update-data-source",
      "notion-update-folder",
      "notion-update-page",
      "notion-update-view",
    ]),
    /*
     * THE READS, NAMED, so a tool Notion adds later is a write until somebody reads it and lists it
     * here.
     *
     * The write list above used to stand alone, and {@link classifyTool} reads an advertised name
     * that list omits as a read. Notion has no read-only scope behind it, and its hosted server
     * grows: by 2026-10-30 it advertised deletes, comment edits, calendar events and agent sessions,
     * none of them on the write list, so every one was offered to a Bot as a read. Naming the reads
     * turns that around, the same way Firecrawl's entry does: an unlisted name is a write.
     *
     * Copied from Notion's published tool reference
     * (https://developers.notion.com/docs/mcp-supported-tools, read 2026-10-30): the tools it
     * describes as searching, fetching, listing, querying or reading, and nothing that creates,
     * changes, moves, deletes, sends or starts anything.
     */
    readTools: Object.freeze([
      "notion-search",
      "notion-connector-search",
      "notion-memory-search",
      "notion-get-tool-access",
      "notion-get-self",
      "notion-download-skill",
      "notion-get-enabled-skills",
      "notion-fetch",
      "notion-get-file-download-urls",
      "notion-list-private-pages",
      "notion-list-shared-pages",
      "notion-list-favorite-pages",
      "notion-list-recent-pages",
      "notion-list-page-backlinks",
      "notion-view-version",
      "notion-get-version-changes",
      "notion-download-attachment",
      "notion-get-comments",
      "notion-get-suggested-edit",
      "notion-get-teams",
      "notion-get-groups",
      "notion-get-users",
      "notion-get-async-task",
      "notion-query-data-sources",
      "notion-query-multiple-data-sources",
      "notion-query-meeting-notes",
      "notion-search-agents",
      "notion-query-sessions",
      "notion-search-sessions",
      "notion-get-session-status",
      "notion-wait-session",
      "notion-list-session-events",
      "notion-read-session-event",
      "notion-calendar-list-calendars",
      "notion-calendar-list-events",
      "notion-calendar-list-coworkers-events",
      "notion-calendar-list-calendar-resources",
      "notion-calendar-list-contacts",
    ]),
    docsUrl: "https://developers.notion.com/guides/mcp/build-mcp-client",
  },
  // Lote 1 (12/11/2026): servidores do próprio fornecedor, sondados sem login. Chaves com sufixo -mcp,
  // para não colidir com linhas de corretor. Nenhuma ferramenta está revisada como leitura: readTools
  // vazio faz toda ferramenta anunciada ser escrita, e escrita pede aprovação (untested).
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "close-mcp",
    title: "Close",
    vendor: "Close",
    summary: "Manage leads, contacts and sales opportunities.",
    category: "Sales and CRM",
    host: "https://mcp.close.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.close.com/oauth2/authorize/",
      tokenUrl: "https://api.close.com/oauth2/token/",
      revokeUrl: "https://api.close.com/oauth2/revoke/",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.close.com/oauth2/register/",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://close.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "attio-mcp",
    title: "Attio",
    vendor: "Attio",
    summary: "Manage customer records and relationships in the CRM.",
    developer: "Attio",
    description: "Reads records, deals and notes in your Attio workspace.",
    version: "1.0.0",
    websiteUrl: "https://attio.com",
    privacyUrl: "https://attio.com/legal/privacy",
    termsUrl: "https://attio.com/legal/services-agreement",
    examplePrompts: Object.freeze([
      "Which open deals had no activity in the last two weeks?",
      "Log a note on the Acme deal with the points from today's call.",
      "Create a task to follow up with this contact next Tuesday.",
    ]),
    category: "Sales and CRM",
    host: "https://mcp.attio.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.attio.com/oidc/authorize",
      tokenUrl: "https://app.attio.com/oidc/token",
      revokeUrl: "https://app.attio.com/oidc/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://app.attio.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://attio.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "folk-mcp",
    title: "Folk",
    vendor: "folk",
    summary: "Organize contacts and relationships in the CRM.",
    category: "Sales and CRM",
    host: "https://mcp.folk.app",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.folk.app/oauth/authorize",
      tokenUrl: "https://api.stytch.folk.app/v1/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.stytch.folk.app/v1/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.folk.app",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "affinity-mcp",
    title: "Affinity",
    vendor: "Affinity",
    summary: "Access relationship and deal lists.",
    category: "Sales and CRM",
    host: "https://mcp.affinity.co",
    path: "/mcp",
    auth: Object.freeze({ kind: "none" }),
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.affinity.co",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    // Documentação do fabricante, que cita este endereço: https://marketplace.gohighlevel.com/docs/other/mcp
    key: "highlevel-mcp",
    title: "HighLevel",
    vendor: "HighLevel",
    summary: "Manage contacts, pipelines and sales automations.",
    category: "Sales and CRM",
    host: "https://services.leadconnectorhq.com",
    path: "/mcp/anthropic/v2",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://services.leadconnectorhq.com/mcp/anthropic/authorize",
      tokenUrl: "https://services.leadconnectorhq.com/mcp/anthropic/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl:
        "https://services.leadconnectorhq.com/mcp/anthropic/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://marketplace.gohighlevel.com/docs/other/mcp",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "instantly-mcp",
    title: "Instantly",
    vendor: "Instantly",
    summary: "Manage cold email outreach campaigns.",
    category: "Sales and CRM",
    host: "https://mcp.instantly.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.instantly.ai/oauth/authorize",
      tokenUrl: "https://api.instantly.ai/oauth/token",
      revokeUrl: "https://api.instantly.ai/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.instantly.ai/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://instantly.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "lemlist-mcp",
    title: "lemlist",
    vendor: "lemlist",
    summary: "Manage outreach campaigns and email sequences.",
    category: "Sales and CRM",
    host: "https://app.lemlist.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.lemlist.com/oauth/authorize",
      tokenUrl: "https://app.lemlist.com/oauth/token",
      revokeUrl: "https://app.lemlist.com/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://app.lemlist.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.lemlist.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "apollo-mcp",
    title: "Apollo.io",
    vendor: "Apollo.io",
    summary: "Search contacts and companies and manage outreach.",
    category: "Sales and CRM",
    host: "https://mcp.apollo.io",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://mcp.apollo.io/mcp/oauth_metadata/redirect_to_authorize",
      tokenUrl: "https://mcp.apollo.io/api/v1/oauth/token",
      revokeUrl: "https://mcp.apollo.io/api/v1/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl:
        "https://mcp.apollo.io/api/v1/oauth/applications/register_oauth_client",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.apollo.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "amplemarket-mcp",
    title: "Amplemarket",
    vendor: "Amplemarket",
    summary: "Search prospects and manage sales sequences.",
    category: "Sales and CRM",
    host: "https://mcp.amplemarket.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.amplemarket.com/oauth/authorize",
      tokenUrl: "https://app.amplemarket.com/oauth/token",
      revokeUrl: "https://app.amplemarket.com/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://app.amplemarket.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.amplemarket.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "superhuman-mcp",
    title: "Superhuman Mail",
    vendor: "Superhuman",
    summary: "Read and organize your email.",
    category: "Email, calendar and meetings",
    host: "https://mcp.mail.superhuman.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.auth.mail.superhuman.com/oauth2/authorize",
      tokenUrl: "https://mcp.auth.mail.superhuman.com/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.auth.mail.superhuman.com/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://superhuman.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "fastmail-mcp",
    title: "Fastmail",
    vendor: "Fastmail",
    summary: "Read and organize your email and calendar.",
    category: "Email, calendar and meetings",
    host: "https://api.fastmail.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.fastmail.com/oauth/authorize",
      tokenUrl: "https://api.fastmail.com/oauth/refresh",
      revokeUrl: "https://api.fastmail.com/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.fastmail.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.fastmail.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "calendly-mcp",
    title: "Calendly",
    vendor: "Calendly",
    summary: "Manage meeting types and bookings.",
    developer: "Calendly",
    description: "Reads meeting types and bookings in your Calendly account.",
    version: "1.0.0",
    websiteUrl: "https://calendly.com",
    privacyUrl: "https://calendly.com/legal/privacy-notice",
    termsUrl: "https://calendly.com/legal/customer-terms-conditions",
    examplePrompts: Object.freeze([
      "Which Calendly meetings do I have this week?",
      "When am I free for a 30-minute meeting on Thursday?",
      "Give me the booking link for my intro call event type.",
    ]),
    category: "Email, calendar and meetings",
    host: "https://mcp.calendly.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://calendly.com/oauth/authorize",
      tokenUrl: "https://calendly.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://calendly.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://calendly.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "fathom-mcp",
    title: "Fathom",
    vendor: "Fathom",
    summary: "Access meeting summaries and transcripts.",
    category: "Email, calendar and meetings",
    host: "https://api.fathom.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://fathom.video/mcp/oauth/authorize",
      tokenUrl: "https://api.fathom.ai/mcp/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.fathom.ai/mcp/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.fathom.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "fireflies-mcp",
    title: "Fireflies.ai",
    vendor: "Fireflies.ai",
    summary: "Access meeting transcripts and summaries.",
    category: "Email, calendar and meetings",
    host: "https://api.fireflies.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.fireflies.ai/authorize",
      tokenUrl: "https://api.fireflies.ai/token",
      revokeUrl: "https://api.fireflies.ai/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.fireflies.ai/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://fireflies.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "otter-mcp",
    title: "Otter",
    vendor: "Otter.ai",
    summary: "Access meeting transcripts and summaries.",
    category: "Email, calendar and meetings",
    host: "https://mcp.otter.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://otter.ai/oauth2/authorize",
      tokenUrl: "https://otter.ai/oauth/token",
      revokeUrl: "https://otter.ai/oauth/revoke_token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://otter.ai/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://otter.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "granola-mcp",
    title: "Granola",
    vendor: "Granola",
    summary: "Access notes and summaries of your meetings.",
    category: "Email, calendar and meetings",
    host: "https://mcp.granola.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp-auth.granola.ai/oauth2/authorize",
      tokenUrl: "https://mcp-auth.granola.ai/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp-auth.granola.ai/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.granola.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    // Documentação do fabricante, que cita este endereço: https://developers.fellow.ai/reference/mcp-server
    key: "fellow-mcp",
    title: "Fellow",
    vendor: "Fellow",
    summary: "Access meeting notes, agendas and action items.",
    category: "Email, calendar and meetings",
    host: "https://fellow.app",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://fellow.app/mcp/authorize",
      tokenUrl: "https://fellow.app/mcp/token",
      revokeUrl: "https://fellow.app/mcp/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://fellow.app/mcp/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://developers.fellow.ai/reference/mcp-server",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "readai-mcp",
    title: "Read AI",
    vendor: "Read AI",
    summary: "Access meeting summaries and transcripts.",
    category: "Email, calendar and meetings",
    host: "https://api.read.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://authn.read.ai/oauth2/auth",
      tokenUrl: "https://authn.read.ai/oauth2/token",
      revokeUrl: "https://authn.read.ai/oauth2/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.read.ai/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.read.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "circleback-mcp",
    title: "Circleback",
    vendor: "Circleback",
    summary: "Access meeting notes and action items.",
    category: "Email, calendar and meetings",
    host: "https://circleback.ai",
    path: "/api/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://circleback.ai/api/oauth/authorize",
      tokenUrl: "https://circleback.ai/api/oauth/access-token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://circleback.ai/api/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://circleback.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "craft-mcp",
    title: "Craft",
    vendor: "Craft Docs",
    summary: "Access documents and notes in Craft.",
    category: "Documents and knowledge",
    host: "https://mcp.craft.do",
    path: "/my/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.craft.do/my/auth/authorize",
      tokenUrl: "https://mcp.craft.do/my/auth/token",
      revokeUrl: "https://mcp.craft.do/my/auth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.craft.do/my/auth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.craft.do",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "gitbook-mcp",
    title: "GitBook",
    vendor: "GitBook",
    summary: "Access documentation and knowledge spaces.",
    category: "Documents and knowledge",
    host: "https://mcp.gitbook.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://oauth.gitbook.com/authorize",
      tokenUrl: "https://oauth.gitbook.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://oauth.gitbook.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.gitbook.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "dropbox-mcp",
    title: "Dropbox",
    vendor: "Dropbox",
    summary: "Access and manage files in Dropbox.",
    developer: "Dropbox",
    description: "Finds and reads files in your Dropbox account.",
    version: "1.0.0",
    websiteUrl: "https://www.dropbox.com",
    privacyUrl: "https://www.dropbox.com/privacy",
    termsUrl: "https://www.dropbox.com/terms",
    examplePrompts: Object.freeze([
      "Find the latest version of the Q3 report in my Dropbox.",
      "Summarize the PDFs in my Contracts folder.",
      "Save this draft to my Dropbox Drafts folder.",
    ]),
    category: "Documents and knowledge",
    host: "https://mcp.dropbox.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://www.dropbox.com/oauth2/authorize",
      tokenUrl: "https://api.dropboxapi.com/oauth2/token",
      revokeUrl: "https://api.dropboxapi.com/2/auth/token/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://www.dropbox.com/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.dropbox.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "evernote-mcp",
    title: "Evernote",
    vendor: "Evernote",
    summary: "Access notes and notebooks in Evernote.",
    category: "Documents and knowledge",
    host: "https://mcp.evernote.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://accounts.evernote.com/auth/authorize",
      tokenUrl: "https://accounts.evernote.com/auth/token",
      revokeUrl: "https://accounts.evernote.com/auth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://accounts.evernote.com/auth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://evernote.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "guru-mcp",
    title: "Guru",
    vendor: "Guru",
    summary: "Search your team's knowledge base.",
    category: "Documents and knowledge",
    host: "https://mcp.api.getguru.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.api.getguru.com/oauth/mcp/authorize",
      tokenUrl: "https://mcp.api.getguru.com/oauth/mcp/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.api.getguru.com/oauth/mcp/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.getguru.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "readwise-mcp",
    title: "Readwise",
    vendor: "Readwise",
    summary: "Access highlights from your reading and books.",
    category: "Documents and knowledge",
    host: "https://mcp2.readwise.io",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://readwise.io/o/authorize/",
      tokenUrl: "https://readwise.io/o/token/",
      revokeUrl: "https://readwise.io/o/revoke-token/",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://readwise.io/o/register/",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://readwise.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "mem-mcp",
    title: "Mem",
    vendor: "Mem",
    summary: "Access notes and memories with search.",
    category: "Documents and knowledge",
    host: "https://mcp.mem.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mem.ai/oauth/consent",
      tokenUrl: "https://api.mem.ai/api/v2/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.mem.ai/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://mem.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "clickup-mcp",
    title: "ClickUp",
    vendor: "ClickUp",
    summary: "Manage tasks, projects and docs.",
    developer: "ClickUp",
    description: "Reads tasks, projects and docs in your ClickUp workspace.",
    version: "1.0.0",
    websiteUrl: "https://clickup.com",
    privacyUrl: "https://clickup.com/terms/privacy",
    termsUrl: "https://clickup.com/terms",
    examplePrompts: Object.freeze([
      "Find my open ClickUp tasks due this week.",
      "Create a ClickUp task for these action items and assign it to me.",
      "Find the latest project update in ClickUp and summarize the open questions.",
    ]),
    category: "Tasks and projects",
    host: "https://mcp.clickup.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.clickup.com/oauth/authorize",
      tokenUrl: "https://mcp.clickup.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.clickup.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://clickup.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    // Documentação do fabricante, que cita este endereço: https://developer.todoist.com/guides/
    key: "todoist-mcp",
    title: "Todoist",
    vendor: "Doist",
    summary: "Manage tasks and to-do lists.",
    developer: "Doist",
    description: "Reads tasks and projects in your Todoist account.",
    version: "1.0.0",
    websiteUrl: "https://www.todoist.com",
    privacyUrl: "https://www.todoist.com/privacy",
    termsUrl: "https://www.todoist.com/terms-of-service",
    examplePrompts: Object.freeze([
      "Which Todoist tasks are due today?",
      "Add these action items to my Todoist Inbox.",
      "Move my overdue Todoist tasks to tomorrow.",
    ]),
    category: "Tasks and projects",
    host: "https://ai.todoist.net",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://todoist.com/oauth/authorize",
      tokenUrl: "https://todoist.com/oauth/access_token",
      revokeUrl: "https://todoist.com/api/v1/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://todoist.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://developer.todoist.com/guides/",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "ticktick-mcp",
    title: "TickTick",
    vendor: "TickTick",
    summary: "Manage tasks, habits and calendar.",
    category: "Tasks and projects",
    host: "https://mcp.ticktick.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://ticktick.com/oauth/authorize",
      tokenUrl: "https://api.ticktick.com/oauth/token",
      revokeUrl: "https://api.ticktick.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.ticktick.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://ticktick.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "basecamp-mcp",
    title: "Basecamp",
    vendor: "37signals",
    summary: "Manage projects, messages and to-dos.",
    category: "Tasks and projects",
    host: "https://mcp.basecamp.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.basecamp.com/oauth/authorizations/new",
      tokenUrl: "https://app.basecamp.com/oauth/tokens",
      revokeUrl: "https://app.basecamp.com/oauth/revocations",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://app.basecamp.com/oauth/clients",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://basecamp.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "dart-mcp",
    title: "Dart",
    vendor: "Dart",
    summary: "Manage tasks and projects with AI help.",
    category: "Tasks and projects",
    host: "https://mcp.dartai.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.dartai.com/authorize",
      tokenUrl: "https://mcp.dartai.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.dartai.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.dartai.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "akiflow-mcp",
    title: "Akiflow",
    vendor: "Akiflow",
    summary: "Organize tasks and your calendar in one place.",
    category: "Tasks and projects",
    host: "https://mcp.akiflow.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://web.akiflow.com/oauth/authorize",
      tokenUrl: "https://web.akiflow.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://web.akiflow.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://akiflow.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "sunsama-mcp",
    title: "Sunsama",
    vendor: "Sunsama",
    summary: "Plan your day with tasks and your calendar.",
    category: "Tasks and projects",
    host: "https://api.sunsama.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.sunsama.com/oauth/authorize",
      tokenUrl: "https://api.sunsama.com/oauth/token",
      revokeUrl: "https://api.sunsama.com/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.sunsama.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.sunsama.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "trello-mcp",
    title: "Trello",
    vendor: "Atlassian",
    summary: "Manage boards, lists and cards.",
    developer: "Atlassian",
    description: "Reads boards, lists and cards in your Trello account.",
    version: "1.0.0",
    websiteUrl: "https://trello.com",
    privacyUrl: "https://www.atlassian.com/legal/privacy-policy",
    termsUrl: "https://www.atlassian.com/legal/atlassian-customer-agreement",
    examplePrompts: Object.freeze([
      "Which Trello cards are assigned to me?",
      "Summarize what is in progress on my board.",
      "Add these action items as cards to my Trello board.",
    ]),
    category: "Tasks and projects",
    host: "https://mcp.trello.com",
    path: "/v1",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://auth.atlassian.com/authorize",
      tokenUrl: "https://auth.atlassian.com/oauth/token",
      revokeUrl: "https://auth.atlassian.com/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl:
        "https://auth.atlassian.com/VCeDsk8ZHncYF1g234fKtc4lNipbBhu3/dcr/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://trello.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "atlassian-mcp",
    title: "Atlassian (Jira e Confluence)",
    vendor: "Atlassian",
    summary: "Access Jira issues and Confluence pages.",
    developer: "Atlassian",
    description:
      "Reads Jira issues and Confluence pages in the sites you authorize.",
    version: "1.0.0",
    websiteUrl: "https://www.atlassian.com",
    privacyUrl: "https://www.atlassian.com/legal/privacy-policy",
    termsUrl: "https://www.atlassian.com/legal/atlassian-customer-agreement",
    examplePrompts: Object.freeze([
      "Which open Jira work items are assigned to me?",
      "Find the Confluence page about our release process and summarize it.",
      "Create a Jira work item for the login bug with steps to reproduce.",
    ]),
    category: "Tasks and projects",
    host: "https://mcp.atlassian.com",
    path: "/v2/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://auth.atlassian.com/authorize",
      tokenUrl: "https://auth.atlassian.com/oauth/token",
      revokeUrl: "https://auth.atlassian.com/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl:
        "https://auth.atlassian.com/VCeDsk8ZHncYF1g234fKtc4lNipbBhu3/dcr/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.atlassian.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "stripe-mcp",
    title: "Stripe",
    vendor: "Stripe",
    summary: "Look up customers, charges and subscriptions.",
    developer: "Stripe",
    description:
      "Reads customers, charges and subscriptions in your Stripe account.",
    version: "1.0.0",
    websiteUrl: "https://stripe.com",
    privacyUrl: "https://stripe.com/privacy",
    termsUrl: "https://stripe.com/ssa",
    examplePrompts: Object.freeze([
      "Look up this payment and explain why it failed.",
      "Summarize this customer's invoices and outstanding balance.",
      "Draft a payment link for the Pro plan at 49 per month.",
    ]),
    category: "Finance and payments",
    host: "https://mcp.stripe.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://access.stripe.com/mcp/oauth2/authorize",
      tokenUrl: "https://access.stripe.com/mcp/oauth2/token",
      revokeUrl: "https://access.stripe.com/mcp/oauth2/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://access.stripe.com/mcp/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://stripe.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "square-mcp",
    title: "Square",
    vendor: "Block",
    summary: "Look up sales, payments and customers.",
    category: "Finance and payments",
    host: "https://mcp.squareup.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.squareup.com/authorize",
      tokenUrl: "https://mcp.squareup.com/token",
      revokeUrl: "https://mcp.squareup.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.squareup.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://squareup.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "qonto-mcp",
    title: "Qonto",
    vendor: "Qonto",
    summary: "Look up company accounts and transactions.",
    category: "Finance and payments",
    host: "https://mcp.qonto.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.qonto.com/authorize",
      tokenUrl: "https://mcp.qonto.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.qonto.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://qonto.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "ramp-mcp",
    title: "Ramp",
    vendor: "Ramp",
    summary: "Manage cards, expenses and reimbursements.",
    category: "Finance and payments",
    host: "https://mcp.ramp.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.ramp.com/oauth/authorize?auth_level=auto",
      tokenUrl: "https://api.ramp.com/developer/v1/token/pkce",
      revokeUrl: "https://api.ramp.com/developer/v1/token/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.ramp.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://ramp.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "brex-mcp",
    title: "Brex",
    vendor: "Brex",
    summary: "Manage cards, expenses and business payments.",
    category: "Finance and payments",
    host: "https://api.brex.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://accounts-api.brex.com/oauth2/default/v1/authorize",
      tokenUrl: "https://accounts-api.brex.com/oauth2/default/v1/token",
      revokeUrl: "https://accounts-api.brex.com/oauth2/default/v1/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.brex.com/v3/clients",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.brex.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "mercury-mcp",
    title: "Mercury",
    vendor: "Mercury",
    summary: "Look up bank accounts and transactions.",
    category: "Finance and payments",
    host: "https://mcp.mercury.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.mercury.com/authorize",
      tokenUrl: "https://mcp.mercury.com/token",
      revokeUrl: "https://mcp.mercury.com/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.mercury.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://mercury.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "airwallex-mcp",
    title: "Airwallex",
    vendor: "Airwallex",
    summary: "Manage payments and accounts in several currencies.",
    category: "Finance and payments",
    host: "https://mcp.airwallex.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.airwallex.com/mcp/authorize",
      tokenUrl: "https://mcp.airwallex.com/mcp/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.airwallex.com/mcp/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.airwallex.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "ynab-mcp",
    title: "YNAB",
    vendor: "YNAB",
    summary: "Look up budgets and financial transactions.",
    category: "Finance and payments",
    host: "https://api.ynab.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.ynab.com/oauth/authorize",
      tokenUrl: "https://app.ynab.com/oauth/token",
      revokeUrl: "https://app.ynab.com/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://app.ynab.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.ynab.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "klaviyo-mcp",
    title: "Klaviyo",
    vendor: "Klaviyo",
    summary: "Manage lists, segments and email and SMS campaigns.",
    category: "Marketing and SEO",
    host: "https://mcp.klaviyo.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.klaviyo.com/authorize",
      tokenUrl: "https://mcp.klaviyo.com/token",
      revokeUrl: "https://mcp.klaviyo.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.klaviyo.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.klaviyo.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "mailerlite-mcp",
    title: "MailerLite",
    vendor: "MailerLite",
    summary: "Manage subscribers, campaigns and automations.",
    category: "Marketing and SEO",
    host: "https://mcp.mailerlite.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.mailerlite.com/authorize",
      tokenUrl: "https://mcp.mailerlite.com/token",
      revokeUrl: "https://mcp.mailerlite.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.mailerlite.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.mailerlite.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "customerio-mcp",
    title: "Customer.io",
    vendor: "Customer.io",
    summary: "Manage messages and automations for customers.",
    category: "Marketing and SEO",
    host: "https://mcp.customer.io",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.customer.io/oauth2/authorize",
      tokenUrl: "https://mcp.customer.io/oauth2/token",
      revokeUrl: "https://mcp.customer.io/oauth2/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.customer.io/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://customer.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "omnisend-mcp",
    title: "Omnisend",
    vendor: "Omnisend",
    summary: "Manage campaigns and automations for online stores.",
    category: "Marketing and SEO",
    host: "https://mcp.omnisend.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.omnisend.com/oauth2/authorize",
      tokenUrl: "https://app.omnisend.com/oauth2/token",
      revokeUrl: "https://app.omnisend.com/oauth2/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://app.omnisend.com/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.omnisend.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "beehiiv-mcp",
    title: "beehiiv",
    vendor: "beehiiv",
    summary: "Manage newsletters, subscribers and publications.",
    category: "Marketing and SEO",
    host: "https://mcp.beehiiv.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.beehiiv.com/authorize",
      tokenUrl: "https://mcp.beehiiv.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.beehiiv.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.beehiiv.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "kit-mcp",
    title: "Kit",
    vendor: "Kit",
    summary: "Manage subscribers, sequences and campaigns.",
    category: "Marketing and SEO",
    host: "https://app.kit.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.kit.com/oauth/authorize",
      tokenUrl: "https://app.kit.com/oauth/token",
      revokeUrl: "https://api.kit.com/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://app.kit.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://kit.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "buffer-mcp",
    title: "Buffer",
    vendor: "Buffer",
    summary: "Schedule and manage social media posts.",
    category: "Marketing and SEO",
    host: "https://mcp.buffer.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://auth.buffer.com/auth",
      tokenUrl: "https://auth.buffer.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://auth.buffer.com/reg",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://buffer.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "metricool-mcp",
    title: "Metricool",
    vendor: "Metricool",
    summary: "Access social media metrics and schedule.",
    category: "Marketing and SEO",
    host: "https://ai.metricool.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.metricool.com/oauth/authorize",
      tokenUrl: "https://app.metricool.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://app.metricool.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://metricool.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "semrush-mcp",
    title: "Semrush",
    vendor: "Semrush",
    summary: "Look up SEO, keywords and competitors.",
    category: "Marketing and SEO",
    host: "https://mcp.semrush.com",
    path: "/v2/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.semrush.com/apis/v4/auth/v0/oauth2/auth",
      tokenUrl:
        "https://api.semrush.com/apis/v4-raw/auth/v1/oauth2/access_token",
      revokeUrl: "https://api.semrush.com/apis/v4/auth/v1/oauth2/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl:
        "https://api.semrush.com/apis/v4-raw/auth/v1/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.semrush.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "typefully-mcp",
    title: "Typefully",
    vendor: "Typefully",
    summary: "Write and schedule posts on X and LinkedIn.",
    category: "Marketing and SEO",
    host: "https://mcp.typefully.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.typefully.com/oauth2/authorize",
      tokenUrl: "https://api.typefully.com/oauth2/token",
      revokeUrl: "https://api.typefully.com/oauth2/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.typefully.com/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://typefully.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "meta-ads-mcp",
    title: "Meta Ads",
    vendor: "Meta",
    summary: "Look up and manage Meta ad campaigns.",
    category: "Marketing and SEO",
    host: "https://mcp.facebook.com",
    path: "/ads",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://www.facebook.com/v27.0/dialog/oauth",
      tokenUrl: "https://graph.facebook.com/v27.0/oauth/access_token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.facebook.com/.well-known/register/ads",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.facebook.com/business",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "intercom-mcp",
    title: "Intercom",
    vendor: "Intercom",
    summary: "Look up conversations, contacts and support.",
    category: "Customer support",
    host: "https://mcp.intercom.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.intercom.com/authorize",
      tokenUrl: "https://mcp.intercom.com/token",
      revokeUrl: "https://mcp.intercom.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.intercom.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.intercom.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    // Documentação do fabricante, que cita este endereço: https://docs.helpscout.com/article/1779-connect-your-ai-agent-with-help-scout-to-search-conversations-and-pull-reports
    key: "helpscout-mcp",
    title: "Help Scout",
    vendor: "Help Scout",
    summary: "Look up support conversations and help articles.",
    category: "Customer support",
    host: "https://mcp.helpscout.net",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.helpscout.net/oauth/authorize",
      tokenUrl: "https://mcp.helpscout.net/oauth/token",
      revokeUrl: "https://mcp.helpscout.net/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.helpscout.net/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl:
      "https://docs.helpscout.com/article/1779-connect-your-ai-agent-with-help-scout-to-search-conversations-and-pull-reports",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "pylon-mcp",
    title: "Pylon",
    vendor: "Pylon",
    summary: "Manage support tickets and customers.",
    category: "Customer support",
    host: "https://mcp.usepylon.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://o.auth.usepylon.com/oauth2/authorize",
      tokenUrl: "https://o.auth.usepylon.com/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://o.auth.usepylon.com/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.usepylon.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "quo-mcp",
    title: "Quo",
    vendor: "Quo",
    summary: "Manage calls and business messages.",
    category: "Customer support",
    host: "https://mcp.quo.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.quo.com/authorize",
      tokenUrl: "https://mcp.quo.com/token",
      revokeUrl: "https://mcp.quo.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.quo.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.quo.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    // Documentação do fabricante, que cita este endereço: https://support.greenhouse.io/hc/en-us/articles/52096319906971
    key: "greenhouse-mcp",
    title: "Greenhouse",
    vendor: "Greenhouse",
    summary: "Manage job postings, candidates and interviews.",
    category: "HR and recruiting",
    host: "https://mcp.greenhouse.io",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://auth.greenhouse.io/authorize",
      tokenUrl: "https://auth.greenhouse.io/token",
      revokeUrl: "https://auth.greenhouse.io/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://auth.greenhouse.io/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://support.greenhouse.io/hc/en-us/articles/52096319906971",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "zapier-mcp",
    title: "Zapier",
    vendor: "Zapier",
    summary: "Run automations across your apps.",
    category: "Automation",
    host: "https://mcp.zapier.com",
    path: "/api/v1/connect",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.zapier.com/oauth/authorize",
      tokenUrl: "https://mcp.zapier.com/api/v1/oauth/token",
      revokeUrl: "https://mcp.zapier.com/api/v1/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.zapier.com/api/v1/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://zapier.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "ifttt-mcp",
    title: "IFTTT",
    vendor: "IFTTT",
    summary: "Trigger automations across apps and devices.",
    category: "Automation",
    host: "https://ifttt.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://ifttt.com/oauth/authorize",
      tokenUrl: "https://ifttt.com/oauth/token",
      revokeUrl: "https://ifttt.com/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://ifttt.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://ifttt.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "mural-mcp",
    title: "Mural",
    vendor: "Mural",
    summary: "Access collaborative boards and notes.",
    category: "Design and creative",
    host: "https://mcp-canvas.mural.co",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp-canvas.mural.co/authorize",
      tokenUrl: "https://mcp-canvas.mural.co/token",
      revokeUrl: "https://mcp-canvas.mural.co/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp-canvas.mural.co/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.mural.co",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "webflow-mcp",
    title: "Webflow",
    vendor: "Webflow",
    summary: "Manage sites and content in Webflow.",
    category: "Design and creative",
    host: "https://mcp.webflow.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.webflow.com/oauth/authorize",
      tokenUrl: "https://mcp.webflow.com/oauth/token",
      revokeUrl: "https://mcp.webflow.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.webflow.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://webflow.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "wix-mcp",
    title: "Wix",
    vendor: "Wix",
    summary: "Manage sites and stores on Wix.",
    category: "Design and creative",
    host: "https://mcp.wix.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.wix.com/authorize",
      tokenUrl: "https://mcp.wix.com/token",
      revokeUrl: "https://mcp.wix.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.wix.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.wix.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "excalidraw-mcp",
    title: "Excalidraw",
    vendor: "Excalidraw",
    summary: "Create diagrams and sketches.",
    category: "Design and creative",
    host: "https://mcp.excalidraw.com",
    path: "/mcp",
    auth: Object.freeze({ kind: "none" }),
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://excalidraw.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "cloudinary-mcp",
    title: "Cloudinary",
    vendor: "Cloudinary",
    summary: "Manage images and videos in the cloud.",
    category: "Design and creative",
    host: "https://asset-management.mcp.cloudinary.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://asset-management.mcp.cloudinary.com/authorize",
      tokenUrl: "https://asset-management.mcp.cloudinary.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://asset-management.mcp.cloudinary.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://cloudinary.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "invideo-mcp",
    title: "InVideo",
    vendor: "invideo",
    summary: "Create and edit videos with AI help.",
    category: "Design and creative",
    host: "https://mcp.invideo.io",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://invideo.io/oauth/authorize",
      tokenUrl: "https://pro-api-auth.invideo.io/oauth/token",
      revokeUrl: "https://pro-api-auth.invideo.io/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://pro-api-auth.invideo.io/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://invideo.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "hostinger-mcp",
    title: "Hostinger",
    vendor: "Hostinger",
    summary: "Manage hosting and domains.",
    category: "Development and hosting",
    host: "https://mcp.hostinger.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://auth.hostinger.com/api/external/v1/oauth-server/authorize",
      tokenUrl: "https://auth.hostinger.com/api/external/v1/oauth-server/token",
      revokeUrl:
        "https://auth.hostinger.com/api/external/v1/oauth-server/token/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl:
        "https://auth.hostinger.com/api/external/v1/oauth-server/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.hostinger.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "wordpress-mcp",
    title: "WordPress.com",
    vendor: "Automattic",
    summary: "Manage sites on WordPress.com.",
    category: "Development and hosting",
    host: "https://public-api.wordpress.com",
    path: "/wpcom/v2/mcp/v1",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://public-api.wordpress.com/oauth2-1/authorize",
      tokenUrl: "https://public-api.wordpress.com/oauth2-1/token",
      revokeUrl: "https://public-api.wordpress.com/oauth2-1/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://public-api.wordpress.com/oauth2-1/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://wordpress.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "vercel-mcp",
    title: "Vercel",
    vendor: "Vercel",
    summary: "Manage projects and releases on Vercel.",
    category: "Development and hosting",
    host: "https://mcp.vercel.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://vercel.com/oauth/authorize",
      tokenUrl: "https://api.vercel.com/login/oauth/token",
      revokeUrl: "https://api.vercel.com/login/oauth/token/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.vercel.com/login/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://vercel.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "cloudflare-mcp",
    title: "Cloudflare",
    vendor: "Cloudflare",
    summary: "Manage sites, DNS and security on Cloudflare.",
    category: "Development and hosting",
    host: "https://mcp.cloudflare.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.cloudflare.com/authorize",
      tokenUrl: "https://mcp.cloudflare.com/token",
      revokeUrl: "https://mcp.cloudflare.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.cloudflare.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.cloudflare.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    // Documentação do fabricante, que cita este endereço: https://docs.netlify.com/welcome/build-with-ai/netlify-mcp-server/
    key: "netlify-mcp",
    title: "Netlify",
    vendor: "Netlify",
    summary: "Manage sites and releases on Netlify.",
    category: "Development and hosting",
    host: "https://mcp.netlify.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.netlify.com/oauth-server/auth",
      tokenUrl: "https://mcp.netlify.com/oauth-server/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.netlify.com/oauth-server/reg",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl:
      "https://docs.netlify.com/welcome/build-with-ai/netlify-mcp-server/",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    // Documentação do fabricante, que cita este endereço: https://mcp.sentry.dev/
    key: "sentry-mcp",
    title: "Sentry",
    vendor: "Sentry",
    summary: "Look up errors and problems in your applications.",
    category: "Development and hosting",
    host: "https://mcp.sentry.dev",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.sentry.dev/oauth/authorize",
      tokenUrl: "https://mcp.sentry.dev/oauth/token",
      revokeUrl: "https://mcp.sentry.dev/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.sentry.dev/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://mcp.sentry.dev/",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    // Documentação do fabricante, que cita este endereço: https://neon.com/docs/ai/neon-mcp-server
    key: "neon-mcp",
    title: "Neon",
    vendor: "Neon",
    summary: "Manage Postgres databases on Neon.",
    category: "Development and hosting",
    host: "https://mcp.neon.tech",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.neon.tech/api/authorize",
      tokenUrl: "https://mcp.neon.tech/api/token",
      revokeUrl: "https://mcp.neon.tech/api/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.neon.tech/api/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://neon.com/docs/ai/neon-mcp-server",
  },
  // Lote 2 (12/11/2026): mesmo critério do lote 1. Chave com -mcp; escrita pede aprovação (untested).
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "smartlead-mcp",
    title: "Smartlead",
    vendor: "Smartlead",
    summary: "Manage cold email campaigns and replies.",
    category: "Sales and CRM",
    host: "https://mcp.smartlead.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.smartlead.ai/oauth/authorize",
      tokenUrl: "https://server.smartlead.ai/api/mcp-oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://server.smartlead.ai/api/mcp-oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.smartlead.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "gojiberry-mcp",
    title: "Gojiberry",
    vendor: "Gojiberry",
    summary: "Find prospects on LinkedIn and manage outreach.",
    category: "Sales and CRM",
    host: "https://mcp.gojiberry.ai",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.gojiberry.ai/authorize",
      tokenUrl: "https://mcp.gojiberry.ai/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.gojiberry.ai/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://gojiberry.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "dealroom-mcp",
    title: "Dealroom",
    vendor: "Dealroom.co",
    summary: "Search companies, investors and funding data.",
    category: "Sales and CRM",
    host: "https://mcp.dealroom.co",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.dealroom.co/oauth/authorize",
      tokenUrl: "https://mcp.dealroom.co/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.dealroom.co/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://dealroom.co",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "harmonic-mcp",
    title: "Harmonic",
    vendor: "Harmonic",
    summary: "Search startups, companies and investors.",
    category: "Sales and CRM",
    host: "https://mcp.api.harmonic.ai",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://login.harmonic.ai/oauth2/authorize",
      tokenUrl: "https://login.harmonic.ai/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://login.harmonic.ai/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://harmonic.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "bird-mcp",
    title: "Bird",
    vendor: "Bird",
    summary: "Send messages and manage contacts across channels.",
    category: "Sales and CRM",
    host: "https://mcp.bird.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://platform.bird.com/v1/oauth/authorize",
      tokenUrl: "https://platform.bird.com/v1/oauth/token",
      revokeUrl: "https://platform.bird.com/v1/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://platform.bird.com/v1/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://bird.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "dataforseo-mcp",
    title: "DataForSEO",
    vendor: "DataForSEO",
    summary: "Look up SEO data, keywords and search rankings.",
    category: "Marketing and SEO",
    host: "https://mcp.dataforseo.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://data.dataforseo.com/oauth/authorize",
      tokenUrl: "https://data.dataforseo.com/oauth/token",
      revokeUrl: "https://data.dataforseo.com/oauth/tokens/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://data.dataforseo.com/oauth/clients/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://dataforseo.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "searchatlas-mcp",
    title: "Search Atlas",
    vendor: "Search Atlas",
    summary: "Analyze SEO, backlinks and competitors.",
    category: "Marketing and SEO",
    host: "https://mcp.searchatlas.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.searchatlas.com/oauth/authorize/",
      tokenUrl: "https://api.searchatlas.com/oauth/token/",
      revokeUrl: "https://api.searchatlas.com/oauth/revoke/",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.searchatlas.com/oauth/register/",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://searchatlas.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "seranking-mcp",
    title: "SE Ranking",
    vendor: "SE Ranking",
    summary: "Track keyword rankings and SEO audits.",
    category: "Marketing and SEO",
    host: "https://api.seranking.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.seranking.com/mcp/authorize",
      tokenUrl: "https://api.seranking.com/mcp/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.seranking.com/mcp/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://seranking.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "windsor-mcp",
    title: "Windsor.ai",
    vendor: "Windsor.ai",
    summary: "Pull marketing and sales data from your ad and sales tools.",
    category: "Marketing and SEO",
    host: "https://mcp.windsor.ai",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.windsor.ai/authorize",
      tokenUrl: "https://mcp.windsor.ai/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.windsor.ai/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://windsor.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "adspirer-mcp",
    title: "Adspirer",
    vendor: "Adspirer",
    summary: "Look up and manage ad campaigns across platforms.",
    category: "Marketing and SEO",
    host: "https://mcp.adspirer.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.adspirer.com/oauth/authorize",
      tokenUrl: "https://mcp.adspirer.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.adspirer.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.adspirer.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "helium10-mcp",
    title: "Helium 10",
    vendor: "Helium 10",
    summary: "Research Amazon products, keywords and sellers.",
    category: "Web search and data",
    host: "https://mcp.helium10.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://members.helium10.com/authhub/api/scenarios/mcp/oauth2/authorize",
      tokenUrl:
        "https://members.helium10.com/authhub/api/scenarios/mcp/oauth2/token",
      revokeUrl:
        "https://members.helium10.com/authhub/api/scenarios/mcp/oauth2/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl:
        "https://members.helium10.com/authhub/api/scenarios/mcp/connect/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.helium10.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "vidiq-mcp",
    title: "vidIQ",
    vendor: "vidIQ",
    summary: "Research YouTube keywords, channels and videos.",
    category: "Marketing and SEO",
    host: "https://mcp.vidiq.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.vidiq.com/mcp/authorize",
      tokenUrl: "https://mcp.vidiq.com/mcp/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.vidiq.com/mcp/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://vidiq.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "mixpanel-mcp",
    title: "Mixpanel",
    vendor: "Mixpanel",
    summary: "Look up product analytics and funnels.",
    category: "Marketing and SEO",
    host: "https://mcp.mixpanel.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mixpanel.com/oauth/authorize",
      tokenUrl: "https://mixpanel.com/oauth/token/",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mixpanel.com/oauth/mcp/register/",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://mixpanel.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "amplitude-mcp",
    title: "Amplitude",
    vendor: "Amplitude",
    summary: "Look up product analytics, funnels and retention.",
    category: "Marketing and SEO",
    host: "https://mcp.amplitude.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.amplitude.com/authorize",
      tokenUrl: "https://mcp.amplitude.com/token",
      revokeUrl: "https://mcp.amplitude.com/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.amplitude.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://amplitude.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "northbeam-mcp",
    title: "Northbeam",
    vendor: "Northbeam",
    summary: "Look up marketing attribution and ad performance.",
    category: "Marketing and SEO",
    host: "https://mcp.northbeam.io",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://auth.northbeam.io/authorize?audience=https%3A%2F%2Fmcp.northbeam.io",
      tokenUrl: "https://auth.northbeam.io/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.northbeam.io/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.northbeam.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "profound-mcp",
    title: "Profound",
    vendor: "Profound",
    summary: "Track how your brand appears in AI answers.",
    category: "Marketing and SEO",
    host: "https://mcp.tryprofound.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://auth.tryprofound.com/oauth2/authorize",
      tokenUrl: "https://auth.tryprofound.com/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://auth.tryprofound.com/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.tryprofound.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "scrapecreators-mcp",
    title: "Scrape Creators",
    vendor: "Scrape Creators",
    summary: "Pull public social media posts and profiles.",
    category: "Web search and data",
    host: "https://api.scrapecreators.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.scrapecreators.com/authorize",
      tokenUrl: "https://api.scrapecreators.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.scrapecreators.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://scrapecreators.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "lark-mcp",
    title: "Lark",
    vendor: "Lark Technologies",
    summary: "Access documents, messages and calendar in Lark.",
    category: "Documents and knowledge",
    host: "https://mcp.larksuite.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://accounts.larksuite.com/oauth/v2/mcp/authorize",
      tokenUrl: "https://accounts.larksuite.com/oauth/v3/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://open.larksuite.com/open-apis/app/v1/dcr",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.larksuite.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "roam-mcp",
    title: "Roam Research",
    vendor: "Roam Research",
    summary: "Search and edit your Roam Research notes.",
    category: "Documents and knowledge",
    host: "https://mcp.roamresearch.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://connect.roamresearch.com/oauth2/authorize",
      tokenUrl: "https://connect.roamresearch.com/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://connect.roamresearch.com/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://roamresearch.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "raindrop-mcp",
    title: "Raindrop.io",
    vendor: "Raindrop.io",
    summary: "Manage saved bookmarks and collections.",
    category: "Documents and knowledge",
    host: "https://api.raindrop.io",
    path: "/rest/v2/ai/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.raindrop.io/v2/oauth/authorize",
      tokenUrl: "https://api.raindrop.io/v2/oauth/access_token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.raindrop.io/v2/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://raindrop.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "typeform-mcp",
    title: "Typeform",
    vendor: "Typeform",
    summary: "Look up forms, responses and results.",
    category: "Marketing and SEO",
    host: "https://api.typeform.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://admin.typeform.com/oauth/authorize",
      tokenUrl: "https://api.typeform.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.typeform.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.typeform.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "restream-mcp",
    title: "Restream",
    vendor: "Restream",
    summary: "Manage live streams and their destinations.",
    category: "Marketing and SEO",
    host: "https://mcp.restream.io",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://oauth.restream.io/login",
      tokenUrl: "https://api.restream.io/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.restream.io/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://restream.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "kajabi-mcp",
    title: "Kajabi",
    vendor: "Kajabi",
    summary: "Manage courses, products and members.",
    category: "Marketing and SEO",
    host: "https://mcp.kajabi.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.kajabi.com/mcp/oauth/authorize",
      tokenUrl: "https://mcp.kajabi.com/mcp/oauth/token",
      revokeUrl: "https://mcp.kajabi.com/mcp/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.kajabi.com/mcp/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.kajabi.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "whop-mcp",
    title: "Whop",
    vendor: "Whop",
    summary: "Manage communities, products and memberships.",
    category: "Marketing and SEO",
    host: "https://mcp.whop.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.whop.com/authorize",
      tokenUrl: "https://mcp.whop.com/token",
      revokeUrl: "https://mcp.whop.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.whop.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://whop.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "spacefast-mcp",
    title: "Spacefast",
    vendor: "Automattic",
    summary: "Manage WordPress sites and content.",
    category: "Development and hosting",
    host: "https://mcp.spacefast.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.spacefast.com/v1/auth/oauth2/authorize",
      tokenUrl: "https://api.spacefast.com/v1/auth/oauth2/token",
      revokeUrl: "https://api.spacefast.com/v1/auth/oauth2/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.spacefast.com/v1/auth/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://spacefast.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "wpvibe-mcp",
    title: "WPVibe",
    vendor: "SeedProd",
    summary: "Build and manage WordPress sites.",
    category: "Development and hosting",
    host: "https://mcp.wpvibe.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.wpvibe.ai/authorize",
      tokenUrl: "https://mcp.wpvibe.ai/token",
      revokeUrl: "https://mcp.wpvibe.ai/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.wpvibe.ai/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://wpvibe.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "knowify-mcp",
    title: "Knowify",
    vendor: "Knowify",
    summary: "Manage contractor jobs, quotes and invoices.",
    category: "Operations and field service",
    host: "https://assistant.knowify.com",
    path: "/api/v2/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://developer.knowify.com/oauth/auth",
      tokenUrl: "https://developer.knowify.com/oauth/token",
      revokeUrl: "https://developer.knowify.com/oauth/token/revocation",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://developer.knowify.com/oauth/reg",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://knowify.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "servicem8-mcp",
    title: "ServiceM8",
    vendor: "ServiceM8",
    summary: "Manage field jobs, quotes and invoices for trades.",
    category: "Operations and field service",
    host: "https://api.servicem8.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://go.servicem8.com/oauth/authorize",
      tokenUrl: "https://api.servicem8.com/oauth/access_token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.servicem8.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.servicem8.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "extend-mcp",
    title: "Extend",
    vendor: "Extend",
    summary: "Manage virtual cards and business spend.",
    category: "Finance and payments",
    host: "https://mcp.paywithextend.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.paywithextend.com/authorize",
      tokenUrl: "https://mcp.paywithextend.com/token",
      revokeUrl: "https://mcp.paywithextend.com/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.paywithextend.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.paywithextend.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "deepledger-mcp",
    title: "DeepLedger",
    vendor: "DeepLedger",
    summary: "Look up accounting records and reconciliations.",
    category: "Finance and payments",
    host: "https://mcp.deepledger.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.deepledger.ai/oauth/authorize",
      tokenUrl: "https://mcp.deepledger.ai/oauth/token",
      revokeUrl: "https://mcp.deepledger.ai/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.deepledger.ai/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://deepledger.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "browserless-mcp",
    title: "Browserless",
    vendor: "Browserless",
    summary: "Run and control headless browsers for automation.",
    category: "Automation",
    host: "https://mcp.browserless.io",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.browserless.io/oauth/authorize",
      tokenUrl: "https://mcp.browserless.io/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.browserless.io/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.browserless.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "apify-mcp",
    title: "Apify",
    vendor: "Apify",
    summary: "Run web scrapers and automation actors.",
    category: "Web search and data",
    host: "https://mcp.apify.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://console.apify.com/authorize/oauth",
      tokenUrl: "https://console-backend.apify.com/oauth/apps/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://console-backend.apify.com/oauth/apps",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://apify.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "tavily-mcp",
    title: "Tavily",
    vendor: "Tavily",
    summary: "Search the web and extract page content.",
    category: "Web search and data",
    host: "https://mcp.tavily.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.tavily.com/authorize",
      tokenUrl: "https://mcp.tavily.com/token",
      revokeUrl: "https://mcp.tavily.com/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.tavily.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.tavily.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "you-mcp",
    title: "You.com",
    vendor: "You.com",
    summary: "Search the web and get cited answers.",
    category: "Web search and data",
    host: "https://api.you.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://auth.you.com/oauth2/v1/apps/agentic/P2jInttRMuXpyYZMbVcsc4C9Z0RT/MS3BitzWFxlSigWFUNJHHNsIYt5qp/authorize",
      tokenUrl:
        "https://auth.you.com/oauth2/v1/apps/agentic/P2jInttRMuXpyYZMbVcsc4C9Z0RT/MS3BitzWFxlSigWFUNJHHNsIYt5qp/token",
      revokeUrl: "https://auth.you.com/oauth2/v1/apps/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl:
        "https://auth.you.com/v1/mgmt/mcp/client/P2jInttRMuXpyYZMbVcsc4C9Z0RT/MS3BitzWFxlSigWFUNJHHNsIYt5qp/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://you.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "higgsfield-mcp",
    title: "Higgsfield",
    vendor: "Higgsfield",
    summary: "Create images and videos with AI.",
    category: "Design and creative",
    host: "https://mcp.higgsfield.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://clerk.higgsfield.ai/oauth/authorize",
      tokenUrl: "https://clerk.higgsfield.ai/oauth/token",
      revokeUrl: "https://clerk.higgsfield.ai/oauth/token/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://clerk.higgsfield.ai/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://higgsfield.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "fal-mcp",
    title: "fal",
    vendor: "fal",
    summary: "Generate images, video and audio with AI models.",
    category: "Design and creative",
    host: "https://mcp.fal.ai",
    path: "/mcp-relay",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://authkit.fal.ai/oauth2/authorize",
      tokenUrl: "https://authkit.fal.ai/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://authkit.fal.ai/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://fal.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "magnific-mcp",
    title: "Magnific",
    vendor: "Magnific",
    summary: "Upscale and enhance images with AI.",
    category: "Design and creative",
    host: "https://mcp.magnific.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://auth.magnific.com/realms/mcp/protocol/openid-connect/auth",
      tokenUrl:
        "https://auth.magnific.com/realms/mcp/protocol/openid-connect/token",
      revokeUrl:
        "https://auth.magnific.com/realms/mcp/protocol/openid-connect/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl:
        "https://auth.magnific.com/realms/mcp/clients-registrations/openid-connect",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.magnific.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "magicpatterns-mcp",
    title: "Magic Patterns",
    vendor: "Magic Patterns",
    summary: "Generate UI designs and components with AI.",
    category: "Design and creative",
    host: "https://mcp.magicpatterns.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://oauth.magicpatterns.com/oauth2/authorize",
      tokenUrl: "https://oauth.magicpatterns.com/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://oauth.magicpatterns.com/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.magicpatterns.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "mobbin-mcp",
    title: "Mobbin",
    vendor: "Mobbin",
    summary: "Search a library of app and web designs.",
    category: "Design and creative",
    host: "https://api.mobbin.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://ujasntkfphywizsdaapi.supabase.co/auth/v1/oauth/authorize",
      tokenUrl: "https://ujasntkfphywizsdaapi.supabase.co/auth/v1/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl:
        "https://ujasntkfphywizsdaapi.supabase.co/auth/v1/oauth/clients/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://mobbin.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "openart-mcp",
    title: "OpenArt",
    vendor: "OpenArt",
    summary: "Create images with AI models.",
    category: "Design and creative",
    host: "https://mcp.openart.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://openart.ai/suite/api/auth/oauth/authorize",
      tokenUrl: "https://openart.ai/suite/api/auth/oauth/token",
      revokeUrl: "https://openart.ai/suite/api/auth/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://openart.ai/suite/api/auth/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://openart.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "opusclip-mcp",
    title: "OpusClip",
    vendor: "OpusClip",
    summary: "Turn long videos into short clips.",
    category: "Design and creative",
    host: "https://mcp.opus.pro",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://focused-horizon-38.authkit.app/oauth2/authorize",
      tokenUrl: "https://focused-horizon-38.authkit.app/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://focused-horizon-38.authkit.app/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.opus.pro",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "picsart-mcp",
    title: "Picsart",
    vendor: "Picsart",
    summary: "Edit images and create graphics.",
    category: "Design and creative",
    host: "https://api.picsart.com",
    path: "/gen-ai/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://auth.picsart.com/api/oauth2/authorize",
      tokenUrl: "https://auth.picsart.com/api/oauth2/token",
      revokeUrl: "https://auth.picsart.com/api/oauth2/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://auth.picsart.com/api/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://picsart.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "riverside-mcp",
    title: "Riverside",
    vendor: "Riverside",
    summary: "Record and edit remote podcasts and videos.",
    category: "Design and creative",
    host: "https://mcp.riverside.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://riverside.com/auth/oauth2/authorize",
      tokenUrl: "https://riverside.com/auth/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://riverside.com/auth/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://riverside.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "videogen-mcp",
    title: "VideoGen",
    vendor: "VideoGen",
    summary: "Generate videos from text and images with AI.",
    category: "Design and creative",
    host: "https://mcp.videogen.io",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://luobljrujjqjayuuoadj.supabase.co/auth/v1/oauth/authorize",
      tokenUrl: "https://luobljrujjqjayuuoadj.supabase.co/auth/v1/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl:
        "https://luobljrujjqjayuuoadj.supabase.co/auth/v1/oauth/clients/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://videogen.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "godaddy-mcp",
    title: "GoDaddy",
    vendor: "GoDaddy",
    summary: "Search domains and manage your GoDaddy account.",
    category: "Development and hosting",
    host: "https://mcp.godaddy.com",
    path: "/",
    auth: Object.freeze({ kind: "none" }),
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.godaddy.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "prisma-mcp",
    title: "Prisma",
    vendor: "Prisma",
    summary: "Manage Prisma Postgres databases and migrations.",
    category: "Development and hosting",
    host: "https://mcp.prisma.io",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://auth.prisma.io/authorize",
      tokenUrl: "https://auth.prisma.io/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://auth.prisma.io/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.prisma.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "railway-mcp",
    title: "Railway",
    vendor: "Railway",
    summary: "Manage apps and databases on Railway.",
    category: "Development and hosting",
    host: "https://mcp.railway.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://backboard.railway.com/oauth/auth",
      tokenUrl: "https://backboard.railway.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://backboard.railway.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://railway.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "digitalocean-mcp",
    title: "DigitalOcean",
    vendor: "DigitalOcean",
    summary: "Manage cloud servers, databases and apps on DigitalOcean.",
    category: "Development and hosting",
    host: "https://mcp.digitalocean.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://cloud.digitalocean.com/v1/oauth/authorize",
      tokenUrl: "https://cloud.digitalocean.com/v1/oauth/token",
      revokeUrl: "https://cloud.digitalocean.com/v1/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://cloud.digitalocean.com/v1/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.digitalocean.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "runpod-mcp",
    title: "Runpod",
    vendor: "Runpod",
    summary: "Manage GPU pods and serverless endpoints.",
    category: "Development and hosting",
    host: "https://mcp.runpod.io",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.runpod.io/authorize",
      tokenUrl: "https://mcp.runpod.io/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.runpod.io/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.runpod.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "sanity-mcp",
    title: "Sanity",
    vendor: "Sanity",
    summary: "Query and manage content in Sanity.",
    category: "Development and hosting",
    host: "https://mcp.sanity.io",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.sanity.io/authorize",
      tokenUrl: "https://mcp.sanity.io/token",
      revokeUrl: "https://mcp.sanity.io/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.sanity.io/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.sanity.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "datadog-mcp",
    title: "Datadog",
    vendor: "Datadog",
    summary: "Look up metrics, logs and incidents in Datadog.",
    category: "Development and hosting",
    host: "https://mcp.datadoghq.com",
    path: "/v1/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.datadoghq.com/oauth2/v1/authorize",
      tokenUrl: "https://app.datadoghq.com/api/v2/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://app.datadoghq.com/api/v2/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.datadoghq.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "postman-mcp",
    title: "Postman",
    vendor: "Postman",
    summary: "Work with Postman collections and APIs.",
    category: "Development and hosting",
    host: "https://mcp.postman.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.postman.com/authorize",
      tokenUrl: "https://mcp.postman.com/token",
      revokeUrl: "https://mcp.postman.com/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.postman.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.postman.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "betterstack-mcp",
    title: "Better Stack",
    vendor: "Better Stack",
    summary: "Look up uptime checks and incidents.",
    category: "Development and hosting",
    host: "https://mcp.betterstack.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://betterstack.com/oauth/authorize",
      tokenUrl: "https://betterstack.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://betterstack.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://betterstack.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "workos-mcp",
    title: "WorkOS",
    vendor: "WorkOS",
    summary: "Manage organizations and single sign-on for apps.",
    category: "Development and hosting",
    host: "https://mcp.workos.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://signin.workos.com/oauth2/authorize",
      tokenUrl: "https://signin.workos.com/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://signin.workos.com/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://workos.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "clerk-mcp",
    title: "Clerk",
    vendor: "Clerk",
    summary: "Manage users and authentication in Clerk.",
    category: "Development and hosting",
    host: "https://mcp.clerk.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://clerk.clerk.com/oauth/authorize",
      tokenUrl: "https://clerk.clerk.com/oauth/token",
      revokeUrl: "https://clerk.clerk.com/oauth/token/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://clerk.clerk.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://clerk.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "convex-mcp",
    title: "Convex",
    vendor: "Convex",
    summary: "Query and manage your Convex backend.",
    category: "Development and hosting",
    host: "https://mcp.convex.dev",
    path: "/mcp",
    auth: Object.freeze({ kind: "none" }),
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.convex.dev",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "lovable-mcp",
    title: "Lovable",
    vendor: "Lovable",
    summary: "Build and edit apps with Lovable.",
    category: "Development and hosting",
    host: "https://mcp.lovable.dev",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://lovable.dev/oauth/authorize",
      tokenUrl: "https://lovable.dev/oauth/token",
      revokeUrl: "https://lovable.dev/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://lovable.dev/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://lovable.dev",
  },
  // Lote 3 (12/11/2026): mesmo critério dos lotes anteriores. Chave com -mcp; escrita pede
  // aprovação (untested).
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "context7-mcp",
    title: "Context7",
    vendor: "Upstash",
    summary: "Look up current documentation for libraries and frameworks.",
    category: "Development and hosting",
    host: "https://mcp.context7.com",
    path: "/mcp",
    auth: Object.freeze({ kind: "none" }),
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://context7.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "huggingface-mcp",
    title: "Hugging Face",
    vendor: "Hugging Face",
    summary: "Search models, datasets and Spaces on Hugging Face.",
    category: "Development and hosting",
    host: "https://huggingface.co",
    path: "/mcp",
    auth: Object.freeze({ kind: "none" }),
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://huggingface.co",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "21st-mcp",
    title: "21st.dev",
    vendor: "21st",
    summary: "Find and generate UI components for your app.",
    category: "Development and hosting",
    host: "https://21st.dev",
    path: "/api/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://clerk.21st.dev/oauth/authorize",
      tokenUrl: "https://clerk.21st.dev/oauth/token",
      revokeUrl: "https://clerk.21st.dev/oauth/token/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://clerk.21st.dev/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://21st.dev",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "agentmail-mcp",
    title: "AgentMail",
    vendor: "AgentMail",
    summary: "Give agents their own email inboxes.",
    category: "Automation",
    host: "https://mcp.agentmail.to",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://clerk.console.agentmail.to/oauth/authorize",
      tokenUrl: "https://clerk.console.agentmail.to/oauth/token",
      revokeUrl: "https://clerk.console.agentmail.to/oauth/token/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://clerk.console.agentmail.to/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.agentmail.to",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "aleph-mcp",
    title: "Aleph",
    vendor: "Aleph",
    summary: "Query and analyze your business data.",
    category: "Data and analytics",
    host: "https://mcp.getaleph.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://getaleph.us.auth0.com/authorize?audience=https%3A%2F%2Fmcp.getaleph.com%2Fmcp",
      tokenUrl: "https://getaleph.us.auth0.com/oauth/token",
      revokeUrl: "https://getaleph.us.auth0.com/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://getaleph.us.auth0.com/oidc/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.getaleph.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "artie-mcp",
    title: "Artie",
    vendor: "Artie",
    summary: "Query your data warehouse in plain language.",
    category: "Data and analytics",
    host: "https://mcp.artie.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://loyal-explorer-16.authkit.app/oauth2/authorize",
      tokenUrl: "https://loyal-explorer-16.authkit.app/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://loyal-explorer-16.authkit.app/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.artie.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "base44-mcp",
    title: "Base44",
    vendor: "Base44",
    summary: "Build and edit apps with Base44.",
    category: "Development and hosting",
    host: "https://app.base44.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.base44.com/oauth/authorize",
      tokenUrl: "https://app.base44.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://app.base44.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://base44.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "brightdata-mcp",
    title: "Bright Data",
    vendor: "Bright Data",
    summary: "Scrape and search public web data at scale.",
    category: "Web search and data",
    host: "https://mcp.brightdata.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://brightdata.com/users/auth/mcp/authorize",
      tokenUrl: "https://brightdata.com/users/auth/mcp/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://brightdata.com/users/auth/mcp/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://brightdata.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "buildkite-mcp",
    title: "Buildkite",
    vendor: "Buildkite",
    summary: "Look up builds, pipelines and job logs.",
    category: "Development and hosting",
    host: "https://mcp.buildkite.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.buildkite.com/oauth/authorize",
      tokenUrl: "https://mcp.buildkite.com/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.buildkite.com/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://buildkite.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "clarify-mcp",
    title: "Clarify",
    vendor: "Searis",
    summary: "Search meetings and customer conversations.",
    category: "Data and analytics",
    host: "https://mcp.clarify.io",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://dcrproxy.clarify.io/authorize",
      tokenUrl: "https://dcrproxy.clarify.io/oauth/token",
      revokeUrl: "https://login.clarify.io/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://dcrproxy.clarify.io/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.clarify.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "deepwiki-mcp",
    title: "DeepWiki",
    vendor: "Cognition",
    summary: "Ask questions about public GitHub repositories.",
    category: "Development and hosting",
    host: "https://mcp.deepwiki.com",
    path: "/mcp",
    auth: Object.freeze({ kind: "none" }),
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://deepwiki.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "floot-mcp",
    title: "Floot",
    vendor: "Floot",
    summary: "Build and edit apps with Floot.",
    category: "Development and hosting",
    host: "https://mcp.floot.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://floot.com/mcp-authorize",
      tokenUrl: "https://mcp.floot.com/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.floot.com/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://floot.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "grafana-mcp",
    title: "Grafana",
    vendor: "Grafana Labs",
    summary: "Query dashboards, metrics and alerts in Grafana.",
    category: "Development and hosting",
    host: "https://mcp.grafana.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.grafana.com/mcp/oauth/authorize",
      tokenUrl: "https://mcp.grafana.com/mcp/oauth/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.grafana.com/mcp/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://grafana.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "hex-mcp",
    title: "Hex",
    vendor: "Hex Technologies",
    summary: "Query data and run analyses in Hex notebooks.",
    category: "Data and analytics",
    host: "https://app.hex.tech",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://auth.app.hex.tech/oauth2/authorize",
      tokenUrl: "https://auth.app.hex.tech/oauth2/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://auth.app.hex.tech/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://hex.tech",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "incidentio-mcp",
    title: "incident.io",
    vendor: "incident.io",
    summary: "Manage incidents, on-call and follow-ups.",
    category: "Development and hosting",
    host: "https://mcp.incident.io",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.incident.io/auth/plugin/authorize",
      tokenUrl: "https://app.incident.io/auth/plugin/token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.incident.io/mcp/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://incident.io",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "launchdarkly-mcp",
    title: "LaunchDarkly",
    vendor: "LaunchDarkly",
    summary: "Manage feature flags and their rollouts.",
    category: "Development and hosting",
    host: "https://mcp.launchdarkly.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://app.launchdarkly.com/trust/oauth/authorize",
      tokenUrl: "https://app.launchdarkly.com/trust/oauth/token",
      revokeUrl: "https://app.launchdarkly.com/trust/oauth/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://app.launchdarkly.com/trust/oauth/register/dcr",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://launchdarkly.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "speko-mcp",
    title: "Speko",
    vendor: "Speko",
    summary: "Run browser-based agent tasks.",
    category: "Automation",
    host: "https://mcp.speko.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://platform.speko.ai/api/auth/oauth2/authorize",
      tokenUrl: "https://platform.speko.ai/api/auth/oauth2/token",
      revokeUrl: "https://platform.speko.ai/api/auth/oauth2/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://platform.speko.ai/api/auth/oauth2/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://speko.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "statsig-mcp",
    title: "Statsig",
    vendor: "Statsig",
    summary: "Manage feature gates, experiments and metrics.",
    category: "Development and hosting",
    host: "https://api.statsig.com",
    path: "/v3/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.statsig.com/v1/oauth/authorize",
      tokenUrl: "https://api.statsig.com/v1/oauth/access_token",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://api.statsig.com/v1/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://statsig.com",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "superme-mcp",
    title: "SuperMe",
    vendor: "SuperMe",
    summary: "Search and organize your personal research.",
    category: "Web search and data",
    host: "https://mcp.superme.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.superme.ai/authorize",
      tokenUrl: "https://mcp.superme.ai/token",
      revokeUrl: "https://mcp.superme.ai/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.superme.ai/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.superme.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "svelte-mcp",
    title: "Svelte",
    vendor: "Svelte",
    summary: "Look up Svelte and SvelteKit docs and examples.",
    category: "Development and hosting",
    host: "https://mcp.svelte.dev",
    path: "/mcp",
    auth: Object.freeze({ kind: "none" }),
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://svelte.dev",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "tinyfish-mcp",
    title: "TinyFish",
    vendor: "TinyFish",
    summary: "Run web automation tasks with AI agents.",
    category: "Automation",
    host: "https://agent.tinyfish.ai",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://clerk.tinyfish.ai/oauth/authorize",
      tokenUrl: "https://clerk.tinyfish.ai/oauth/token",
      revokeUrl: "https://clerk.tinyfish.ai/oauth/token/revoke",
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://clerk.tinyfish.ai/oauth/register",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.tinyfish.ai",
  },
  {
    // OAuth não testado: a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "twilio-docs-mcp",
    title: "Twilio Docs",
    vendor: "Twilio",
    summary: "Look up Twilio docs and code examples.",
    category: "Development and hosting",
    host: "https://mcp.twilio.com",
    path: "/docs",
    auth: Object.freeze({ kind: "none" }),
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.twilio.com",
  },
  // Lote 4 (12/11/2026): mesmo critério dos lotes anteriores. Chave com -mcp; escrita pede
  // aprovação (untested).
  {
    // OAuth não testado: o administrador cadastra o cliente no fornecedor; a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "salesloft-mcp",
    title: "Salesloft",
    vendor: "Salesloft",
    summary: "Look up people, accounts and opportunities in Salesloft.",
    category: "Sales and CRM",
    host: "https://mcp.salesloft.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://accounts.salesloft.com/oauth/authorize",
      tokenUrl: "https://accounts.salesloft.com/oauth/token",
      revokeUrl: "https://accounts.salesloft.com/oauth/revoke",
      scopes: Object.freeze([
        "accounts:read",
        "conversations:read",
        "opportunities:read",
        "people:read",
        "team:read",
      ]),
      tokenAuthMethod: "client_secret_basic",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    readOnly: true,
    untested: true,
    docsUrl: "https://www.salesloft.com",
  },
  {
    // OAuth não testado: o administrador cadastra o cliente no fornecedor; a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "lusha-mcp",
    title: "Lusha",
    vendor: "Lusha",
    summary: "Look up business contacts and company data.",
    category: "Sales and CRM",
    host: "https://mcp.lusha.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://auth.lusha.com/oauth-ui/authorize",
      tokenUrl: "https://auth.lusha.com/oauth/token",
      revokeUrl: "https://auth.lusha.com/oauth/revoke",
      scopes: Object.freeze(["mcp"]),
      tokenAuthMethod: "client_secret_basic",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.lusha.com",
  },
  {
    // OAuth não testado: o administrador cadastra o cliente no fornecedor; a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "zoominfo-mcp",
    title: "ZoomInfo",
    vendor: "ZoomInfo",
    summary: "Look up company and contact data for prospecting.",
    category: "Sales and CRM",
    host: "https://mcp.zoominfo.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.zoominfo.com/oauth/authorize",
      tokenUrl: "https://okta-login.zoominfo.com/oauth2/default/v1/token",
      revokeUrl: "https://okta-login.zoominfo.com/oauth2/default/v1/revoke",
      scopes: Object.freeze(["openid", "offline_access", "zi_mcp"]),
      tokenAuthMethod: "client_secret_basic",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://www.zoominfo.com",
  },
  {
    // OAuth não testado: o administrador cadastra o cliente no fornecedor; a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "pandadoc-mcp",
    title: "PandaDoc",
    vendor: "PandaDoc",
    summary: "Look up documents and their status in PandaDoc.",
    category: "Documents and knowledge",
    host: "https://mcp.pandadoc.com",
    path: "/v1/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.pandadoc.com/authorize",
      tokenUrl: "https://mcp.pandadoc.com/token",
      scopes: Object.freeze(["read", "documents:read"]),
      tokenAuthMethod: "client_secret_basic",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    readOnly: true,
    untested: true,
    docsUrl: "https://www.pandadoc.com",
  },
  {
    // OAuth não testado: o administrador cadastra o cliente no fornecedor; a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "pennylane-mcp",
    title: "Pennylane",
    vendor: "Pennylane",
    summary: "Look up accounting, invoices and financial reports.",
    category: "Finance and payments",
    host: "https://mcp.pennylane.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.pennylane.com/oauth/authorize",
      tokenUrl: "https://mcp.pennylane.com/oauth/token",
      revokeUrl: "https://mcp.pennylane.com/oauth/revoke",
      scopes: Object.freeze([
        "mcp:account:read",
        "mcp:changelog:read",
        "mcp:companies:read",
        "mcp:company:read",
        "mcp:customer:read",
        "mcp:customer_invoice:read",
        "mcp:customer_payment:read",
        "mcp:financial_report:read",
        "mcp:firm_file:read",
        "mcp:journal:read",
        "mcp:ledger_account:read",
        "mcp:ledger_entry:read",
        "mcp:ledger_entry_line:read",
        "mcp:product:read",
        "mcp:supplier:read",
        "mcp:supplier_invoice:read",
        "mcp:supplier_payment:read",
        "mcp:tax_return:read",
        "mcp:transaction:read",
        "mcp:trial_balance:read",
        "mcp:vat_return:read",
        "openid",
      ]),
      tokenAuthMethod: "client_secret_basic",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    readOnly: true,
    untested: true,
    docsUrl: "https://www.pennylane.com",
  },
  {
    // OAuth não testado: o administrador cadastra o cliente no fornecedor; a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "miro-mcp",
    title: "Miro",
    vendor: "Miro",
    summary: "Look up boards in Miro.",
    category: "Design and creative",
    host: "https://mcp.miro.com",
    path: "/",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://mcp.miro.com/authorize",
      tokenUrl: "https://mcp.miro.com/token",
      scopes: Object.freeze(["boards:read", "openid"]),
      tokenAuthMethod: "client_secret_basic",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    readOnly: true,
    untested: true,
    docsUrl: "https://miro.com",
  },
  {
    // OAuth não testado: o administrador cadastra o cliente no fornecedor; a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "supabase-mcp",
    title: "Supabase",
    vendor: "Supabase",
    summary: "Look up projects, databases and storage in Supabase.",
    category: "Development and hosting",
    host: "https://mcp.supabase.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://api.supabase.com/v1/oauth/authorize",
      tokenUrl: "https://api.supabase.com/v1/oauth/token",
      scopes: Object.freeze([
        "organizations:read",
        "projects:read",
        "database:read",
        "analytics:read",
        "edge_functions:read",
        "storage:read",
      ]),
      tokenAuthMethod: "client_secret_basic",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    readOnly: true,
    untested: true,
    docsUrl: "https://supabase.com",
  },
  {
    // OAuth não testado: o administrador cadastra o cliente no fornecedor; a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "gitlab-mcp",
    title: "GitLab",
    vendor: "GitLab",
    summary: "Look up repositories and project data in GitLab.",
    category: "Development and hosting",
    host: "https://gitlab.com",
    path: "/api/v4/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://gitlab.com/oauth/authorize",
      tokenUrl: "https://gitlab.com/oauth/token",
      revokeUrl: "https://gitlab.com/oauth/revoke",
      scopes: Object.freeze([
        "mcp",
        "read_api",
        "read_user",
        "read_repository",
        "openid",
      ]),
      tokenAuthMethod: "client_secret_basic",
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://about.gitlab.com",
  },
  {
    // OAuth não testado: o administrador cadastra o cliente no fornecedor; a tela de consentimento e as ferramentas ainda não foram percorridas com uma conta.
    key: "coda-mcp",
    title: "Coda",
    vendor: "Superhuman",
    summary: "Look up docs and tables in Coda.",
    category: "Documents and knowledge",
    host: "https://coda.io",
    path: "/apis/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://coda.io/v4/api/oauth2/authorize",
      tokenUrl: "https://coda.io/v4/api/oauth2/token",
      scopes: Object.freeze(["mcp:all"]),
    },
    writeTools: Object.freeze([]),
    readTools: Object.freeze([]),
    untested: true,
    docsUrl: "https://coda.io",
  },
  {
    /*
     * #144: o CEO escolheu um conector só, o Work IQ, no lugar dos sete servidores por app do
     * Microsoft 365. É o caminho que a própria Microsoft indica: um endpoint remoto fixo, com
     * ferramentas genéricas sobre caminhos do Graph, autenticação Entra delegada e consentimento
     * de administrador. Host e caminho são fixos; o tenant entra na autorização, nunca no URL.
     */
    key: "microsoft-365",
    title: "Microsoft 365",
    vendor: "Microsoft",
    summary:
      "Email, calendar, OneDrive, Teams, SharePoint and company profiles.",
    category: "Productivity",
    description:
      "Reads and acts on the company's Microsoft 365 data — email, calendar, files in OneDrive and SharePoint, Teams chats, and people in the directory — with the permissions of the person signed in. Requires the company's Microsoft 365 administrator to approve access.",
    websiteUrl: "https://www.microsoft.com/microsoft-365",
    privacyUrl: "https://privacy.microsoft.com/privacystatement",
    termsUrl: "https://www.microsoft.com/licensing/terms/",
    examplePrompts: Object.freeze([
      "Which emails from today need an answer?",
      "Do I have a free hour tomorrow afternoon?",
      "What was decided in the project channel yesterday?",
    ]),
    host: "https://workiq.svc.cloud.microsoft",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      authorizationUrl:
        "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
      tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      manageAccessUrl: "https://myapps.microsoft.com",
      scopes: Object.freeze([
        "api://workiq.svc.cloud.microsoft/WorkIQAgent.Ask",
        "offline_access",
      ]),
    },
    writeTools: Object.freeze([
      "create_entity",
      "update_entity",
      "delete_entity",
      "do_action",
    ]),
    readTools: Object.freeze([
      "fetch",
      "fetch_blob",
      "call_function",
      "ask",
      "retrieve",
      "list_agents",
      "get_schema",
      "search_paths",
    ]),
    docsUrl:
      "https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/work-iq/mcp/overview",
  },
  {
    key: "routines",
    title: "Routines",
    vendor: "Turno",
    summary:
      "Standing instructions a Bot runs on a schedule, as whoever scheduled them.",
    personalSummary: "Standing instructions your Bots run on a schedule.",
    // First-party and in-process: no host to dial, no credential to hold. Always on, for every Bot.
    host: "builtin://routines",
    path: "/",
    transport: "builtin-routines",
    auth: Object.freeze({ kind: "builtin" }),
    writeTools: Object.freeze([
      "create_routine",
      "schedule_follow_up",
      "update_routine",
      "delete_routine",
      "create_trigger",
      "pause_trigger",
      "resume_trigger",
      "delete_trigger",
      "create_goal",
      "update_goal",
      "run_goal",
      "pause_goal",
      "resume_goal",
      "complete_goal",
    ]),
    // TODO(docs): Turno's own routines guide when the documentation site exists.
    docsUrl: "",
  },
  {
    key: "email-app-password",
    title: "Email (app password)",
    vendor: "Turno",
    summary: "Read and send email with an app password over IMAP and SMTP.",
    category: "Email, calendar and meetings",
    host: "builtin://email-app-password",
    path: "/",
    transport: "builtin-email",
    auth: Object.freeze({ kind: "builtin" }),
    writeTools: Object.freeze(["email_send"]),
    readTools: Object.freeze(["email_search", "email_read"]),
    docsUrl: "",
  },
]);

const BY_KEY = new Map(CATALOGUE.map((entry) => [entry.key, entry]));

/** Compiled once from the frozen source strings above. Never from anything a caller supplied. */
const PATTERNS = new Map(
  CATALOGUE.filter((entry) => entry.hostPattern !== undefined).map((entry) => [
    entry.key,
    new RegExp(entry.hostPattern as string),
  ]),
);

/**
 * Which kind of credential this entry's server record may be pointed at, or null when it takes none
 * from the caller.
 *
 * Beside the entry rather than at the call site, because it is a property of the vendor's auth and
 * not of the request. `deployment-bearer` is the only kind that means "one token this deployment
 * holds for this server", which is what `mcp` names in the vault. A `user-oauth` server is answered
 * with the asker's own grant and its OAuth client is registered through its own call, which mints
 * the credential itself, so an id offered when the server is added is never the right one whatever
 * kind it names. A server needing no credential takes none.
 */
export function serverCredentialKind(entry: CatalogueEntry): "mcp" | null {
  return entry.auth.kind === "deployment-bearer" ? "mcp" : null;
}

/** The header this entry's deployment token is sent in, when it is not `Authorization`. */
export function tokenHeaderFor(
  entry: CatalogueEntry | null,
): string | undefined {
  return entry?.auth.kind === "deployment-bearer"
    ? entry.auth.header
    : undefined;
}

export function catalogueEntry(key: string): CatalogueEntry | null {
  return BY_KEY.get(key) ?? null;
}

/**
 * Whether an action through this entry asks a person every time, whatever their switch, a saved allow
 * or "allow for this conversation" says. A write through an untested connector is that action: its
 * consent and its tools have not been exercised, so the write waits for a person's answer. A read is
 * not asked about this way, and a connector once tested and reviewed is not either.
 */
export function requiresApprovalFor(
  entry: CatalogueEntry | null,
  effect: "read" | "write",
): boolean {
  return entry?.untested === true && effect !== "read";
}

/**
 * The summary a person reads in this edition: the personal one where the entry has one and the
 * personal edition is running, the team one everywhere else. For the browser only; nothing a model
 * reads goes through here.
 */
export function summaryFor(entry: CatalogueEntry): string {
  return currentEdition() === "personal"
    ? (entry.personalSummary ?? entry.summary)
    : entry.summary;
}

/**
 * Is this host one this entry is allowed to be pointed at?
 *
 * Compares the RAW host string, case-sensitively, and returns false for anything it does not
 * positively recognise. Every branch that cannot prove admissibility returns false rather than
 * falling through, because the failure mode of the opposite arrangement is a deployment reaching an
 * address nobody chose.
 */
export function hostAdmissible(entry: CatalogueEntry, host: string): boolean {
  if (entry.host !== null) return entry.host === host;
  const pattern = PATTERNS.get(entry.key);
  if (!pattern) return false;
  return pattern.test(host);
}

/**
 * The URL this server is reached at, or null if the request is not admissible.
 *
 * `instanceHost` is only consulted for a per-instance vendor, and only after the pattern accepts it.
 * The path is always the catalogue's, never the caller's, so an admissible host cannot reach some
 * other endpoint on the same machine.
 */
export function resolveServerUrl(
  key: string,
  instanceHost?: string,
): { url: string; entry: CatalogueEntry } | null {
  const entry = catalogueEntry(key);
  if (!entry) return null;

  const host = entry.host ?? instanceHost ?? null;
  if (host === null) return null;
  if (!hostAdmissible(entry, host)) return null;

  // The path is joined rather than concatenated blindly so a root path does not produce a double
  // slash, which some servers treat as a different route.
  const path = entry.path === "/" ? "" : entry.path;
  return { url: `${host}${path}`, entry };
}

/**
 * What this tool does, in the only two categories a policy author cares about.
 *
 * A RECORDED EFFECT MAY NARROW WHAT A BOT MAY DO AND MAY NEVER WIDEN IT. That is the criterion the
 * order below is built from, and it is why the reviewed write list is consulted FIRST. Both sources
 * are trusted to make an action a write; only the reviewed one is trusted to make an action a read
 * where the other says write. `writeTools` was read by a person before it shipped. A recorded effect
 * arrives from a vendor listing into a plain `text` column with no check constraint, so it is
 * whatever was last written there, by a refresh or by a hand on a psql prompt. A value in that column
 * therefore cannot take an action off the reviewed list.
 *
 * THREE SOURCES, CONSULTED IN THIS ORDER. Whether the server advertised the name at all: it did not,
 * the name came from a model and the answer is write, and nothing later overrides that. Then the
 * reviewed write list, which settles a name it holds as a write. Then what the vendor recorded, where
 * exactly `read` is a read and every other value it holds — a recorded write, an unrecognised label,
 * a different case, the empty string — is a write. Where the column holds nothing at all the reviewed
 * list finishes the job: an advertised name it declines to call a write is a read.
 *
 * Unknown counts as a write throughout. A server with no catalogue entry behind it is a write unless
 * the vendor recorded a read for that action — there is no reviewed list to consult, so an unlabelled
 * action of theirs has nothing saying it is safe.
 *
 * So there are two ways to earn a read, and both require somebody to have said so. Either the vendor
 * labelled the action a read and no reviewed list contradicts them, or the server advertised it and a
 * reviewed list declined to call it a write. Guessing permissively is recoverable only in those two
 * cases; everywhere else the answer is a write.
 */
export function classifyTool(
  entry: CatalogueEntry | null,
  toolName: string,
  advertised: boolean,
  /**
   * What the vendor said about this action when it was listed, or null when nothing did.
   *
   * Consulted AFTER the entry's write list, so it can only agree with review or add to it. It is the
   * only source that can exist for a broker's catalogue — Composio labels every one of Gmail's
   * sixty-three actions, and no reviewed list here could keep pace with several hundred apps that
   * change weekly — so where review said nothing it is the whole answer.
   *
   * PRESENCE, NOT TRUTHINESS, is what makes it consulted, and only the exact string `read` produces a
   * read. A recorded write, an unrecognised value, a different case and the EMPTY STRING are all
   * writes: the empty string is a value the column holds rather than a silence, and reading it as
   * "nothing was recorded" would send an advertised action no reviewed list names down the read
   * branch. Null and undefined are the column saying nothing, and fall through to the reviewed list.
   * So a column somebody typed into by hand, or a label a vendor adds later that this code has never
   * heard of, cannot widen what a Bot may do unasked.
   */
  recorded?: string | null,
): "read" | "write" {
  // A name the server never listed came from a model, and nothing reviewed says it only reads —
  // checked first, so neither later source can rescue a name that was never advertised.
  if (!advertised) return "write";
  // The reviewed list outranks the column, and only in this direction: a name a person reviewed as a
  // write stays a write whatever the listing recorded about it.
  if (entry?.writeTools.includes(toolName)) return "write";
  // An entry that names its reads names all of them, so anything else it advertises is a write.
  if (entry?.readTools && !entry.readTools.includes(toolName)) return "write";
  // Anything the column holds settles the rest. `typeof` rather than truthiness so the empty string
  // is treated as the value it is instead of as an absence of one.
  if (typeof recorded === "string")
    return recorded === "read" ? "read" : "write";
  // A server an administrator added by URL has no reviewed tool catalogue behind it, so nothing here
  // can say a tool of theirs only reads. Everything it offers is a write.
  if (!entry) return "write";
  // Advertised, not on the reviewed write list, and nothing recorded. Two sources had the chance to
  // call it a write and neither did.
  return "read";
}

/**
 * Whether an advertised tool says it only reads: the question a check-in asks, and only a check-in.
 *
 * A CHECK-IN IS NOBODY'S TURN. It runs in the background and acts on nothing, so the one thing it
 * needs to know about a tool is whether calling it can change anything. Chat asks a different
 * question, which is whether to ask the person first, and {@link classifyTool} answers that one. The
 * two are kept apart on purpose: a check-in only ever reaches an app the person connected with their
 * own account (see `ServerAccess.ownCredential`), and for those the tool's own label is trusted here
 * while chat goes on answering exactly as it did.
 *
 * WHICH LABELS COUNT, in the order they are read:
 * - The server said it destroys something (`destructiveHint`, a broker's destructive flag), or a
 *   broker said nothing about it at all (`unclassified`): never. This wins over everything,
 *   including a read-only label beside it. See {@link mightDestroy}.
 * - A reviewed write list names it: never. A person read that list; a label is the vendor's.
 * - {@link classifyTool} calls it a read: a broker's own read label (Composio, Arcade), or a
 *   reviewed list that names it a read or declined to call it a write.
 * - The server marked it `readOnlyHint` (`declaredRead`, recorded at refresh and believed only here).
 *
 * Anything else has no read-only label, and a check-in is not offered it: it raises what it would
 * need done as an item for the person instead.
 */
export function labelledRead(
  entry: CatalogueEntry | null,
  toolName: string,
  tool: {
    /** What the vendor recorded for it, as `classifyTool` reads it. */
    effect: string | null;
    destructive: boolean;
    unclassified?: boolean;
    /** The server's own `readOnlyHint`, as the listing recorded it. */
    declaredRead: boolean;
  },
): boolean {
  if (mightDestroy(tool)) return false;
  if (entry?.writeTools.includes(toolName)) return false;
  if (classifyTool(entry, toolName, true, tool.effect) === "read") return true;
  return tool.declaredRead;
}

/**
 * Whether a background read must keep away from this tool: its vendor said it destroys something,
 * or a broker listed it and said nothing about what it does (`mcpTools.unclassified`). The second is
 * not a claim that it destroys anything, so it doesn't make a call always ask; it is only not a
 * claim that it doesn't.
 */
export function mightDestroy(tool: {
  destructive: boolean;
  unclassified?: boolean;
}): boolean {
  return tool.destructive || tool.unclassified === true;
}

/**
 * Whether a person reviewed this tool as a read: the one kind of call a task started from a
 * check-in makes without asking.
 *
 * A TASK ASKS BEFORE EVERY CHANGE, so what it runs unasked has to be a read by construction, not by
 * anybody's description of it. That leaves only the reviewed `readTools` list. Every other source
 * {@link labelledRead} accepts is a label: a server's `readOnlyHint` is the server describing itself,
 * and the MCP specification says a client must treat annotations as untrusted unless the server is
 * trusted; a broker's read tag is assigned best-effort from the action's description (Composio's
 * tool-tags page says so); and a name missing from a write list is an omission, which is how a tool
 * a vendor adds later would pass. Each of those is still a read for a check-in, which only reads.
 * In a task they ask, like any change.
 *
 * A destructive label, a broker's silence or a reviewed write still wins over the read list.
 */
export function reviewedRead(
  entry: CatalogueEntry | null,
  toolName: string,
  tool: { destructive: boolean; unclassified?: boolean },
): boolean {
  if (mightDestroy(tool) || !entry?.readTools) return false;
  if (entry.writeTools.includes(toolName)) return false;
  return entry.readTools.includes(toolName);
}

/**
 * Words that make a parameter name a credential, wherever they appear in it.
 *
 * A containment test rather than a list of exact names, because the exact-name version of this rule
 * refused `?token=` and accepted `?auth_token=`, `?api_token=`, `?session_token=` and every other
 * spelling one word away. An operator has no way to know which of those the check happens to hold,
 * so a rule that only refuses the names somebody thought of reads as a guard while behaving like a
 * gap.
 *
 * Not shared with `sensitiveKeys` in `audit.ts`: that module reaches the database and this function
 * deliberately imports nothing that does. The two also want different contents, since audit redacts
 * `content`, `prompt` and `result`, which are payload field names and mean nothing here.
 */
const CREDENTIAL_WORDS = [
  "token",
  "secret",
  "password",
  "passwd",
  "credential",
  "signature",
  "bearer",
];

/**
 * Names that are a credential on their own but are too short to contain safely.
 *
 * `sig` is the reason this list is separate from the one above: "design" contains it. These are
 * compared whole, so an ordinary word carrying the same three letters is left alone.
 */
const CREDENTIAL_NAMES = new Set([
  "auth",
  "authorization",
  "pass",
  "pwd",
  "sig",
]);

/**
 * Does this parameter name say it holds a credential?
 *
 * Names are compared with their separators dropped, so `api_key`, `apiKey` and `x-api-key` are one
 * question rather than three. A name ending in "key" is a credential and a name merely containing it
 * is not, which is what keeps `keyword` and `monkey` apart; "author" is likewise not "auth".
 *
 * It over-refuses in one direction on purpose. A parameter this rule misreads costs an operator a
 * rename, and one it misses is written to an append-only audit row that cannot be deleted.
 */
function readsAsCredential(name: string): boolean {
  const normalized = name.replaceAll(/[^a-zA-Z0-9]/g, "").toLowerCase();
  if (CREDENTIAL_NAMES.has(normalized) || normalized.endsWith("key")) {
    return true;
  }
  return CREDENTIAL_WORDS.some((word) => normalized.includes(word));
}

/**
 * The refusal a public host gets over plain http. The local list is in the sentence so the person
 * does not have to guess which address would have been accepted.
 */
export const PUBLIC_HTTP_REFUSAL =
  "An MCP server on the public internet must be reached over https. Plain http is only accepted for a server on this computer or in your local network.";

/** The same rule in the team edition, where local http has not been turned on. */
export const LOCAL_HTTP_EDITION_REFUSAL =
  "Plain http to your own network is only accepted in the personal edition. Use https.";

/**
 * Whether this URL is the personal edition's plain-http local case. The hostname is checked here;
 * the resolver's answer is checked by {@link customUrlRefusalAsync}, so a public name resolving
 * private never gets in.
 */
export function localHttpAdmitted(url: URL): boolean {
  return (
    currentEdition() === "personal" &&
    url.protocol === "http:" &&
    isLocalHttpHost(url.hostname)
  );
}

/**
 * The one exception to the floor below, and only when an operator turns it on: an MCP server on this
 * machine's own loopback address, `127.0.0.1` or `[::1]`, over http or https.
 *
 * For developing an MCP server against OpenBot and for the end-to-end tests that run one, never for
 * a deployment people use: `OPENBOT_ALLOW_LOOPBACK_MCP=1` in the environment, and nothing a request
 * carries, turns it on. Every other address keeps every rule, and a loopback address with userinfo
 * in it is still refused.
 */
function loopbackServerAdmitted(url: URL): boolean {
  if (process.env.OPENBOT_ALLOW_LOOPBACK_MCP !== "1") return false;
  if (url.username || url.password) return false;
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return url.hostname === "127.0.0.1" || url.hostname === "[::1]";
}

/**
 * Is this a URL an administrator may point the deployment at?
 *
 * A curated entry is reviewed in code; this is the other path, and it needs its own floor because
 * "add an MCP server" is otherwise a request-forgery primitive aimed at whatever the server can
 * reach: cloud metadata endpoints, databases on the same network, admin panels bound to localhost.
 * The rules are deliberately blunt.
 *
 * HTTPS only, because the credential is a bearer token and plaintext is not negotiable.
 * No address literals, localhost or internal suffixes, because those point at the deployment rather
 * than a vendor service.
 *
 * This is static URL validation: it checks the literal host string and scheme before storage. DNS
 * resolution and per-request network policy are separate deployment controls.
 */
export function customUrlRefusal(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "That is not a URL.";
  }

  if (loopbackServerAdmitted(url)) return null;

  /*
   * PLAIN HTTP, FOR THE PERSON'S OWN MACHINE OR NETWORK (#594). The personal edition is one person
   * with one computer, and an MCP server they run there has no certificate. The static check admits
   * the host shapes; {@link customUrlRefusalAsync} resolves the name and judges the answer, which is
   * what keeps a public name that points at 127.0.0.1 out.
   *
   * In the team edition the old rule stands: a deployment with other people's credentials in it
   * does not get to dial plain http into its own network.
   */
  const localHttp = localHttpAdmitted(url);
  if (url.protocol !== "https:" && !localHttp) {
    return url.protocol === "http:" && isLocalHttpHost(url.hostname)
      ? LOCAL_HTTP_EDITION_REFUSAL
      : PUBLIC_HTTP_REFUSAL;
  }

  // Userinfo is not part of the host, so none of the host rules below would look at it, and what is
  // typed here is stored verbatim: addCustomServer writes the string into mcp_servers.url and into
  // the configuration.changed audit payload, whose redaction keys on the field name rather than the
  // value. A secret written this way would sit in the trail in clear text. The refusal deliberately
  // does not echo the URL back.
  if (url.username || url.password) {
    return "Put the credential in the token field rather than in the address.";
  }

  /*
   * The query is the other half of the same hole, and the fragment is the half after that.
   *
   * No host rule below reads either one, and both are stored and audited with the rest of the
   * string, so a token written here is as durable and as readable as one written into the userinfo.
   * The fragment never reaches the server at all, which is why it is not a request-forgery concern
   * and is still a disclosure one: what this rule is about is where the string ends up, not where
   * the request goes.
   *
   * The test is on the parameter name rather than on the presence of a query, because vendors
   * legitimately route and version with parameters. A floor that refused every one of them would be
   * one an operator works around rather than with, and an ordinary `#section` is left alone for the
   * same reason.
   */
  const hash = url.hash.replace(/^#/, "");
  const marker = hash.indexOf("?");
  const fragment =
    marker === -1 ? [hash] : [hash.slice(0, marker), hash.slice(marker + 1)];
  const named = [
    ...url.searchParams.keys(),
    ...fragment.flatMap((part) => [...new URLSearchParams(part).keys()]),
  ];
  if (named.some(readsAsCredential)) {
    return "Put the credential in the token field rather than in the address.";
  }

  /*
   * The local case ends here: its host shape was already accepted, and the remaining rules below
   * exist to keep a PUBLIC address from pointing back into this network. A local one is the point.
   */
  if (localHttp) return null;

  // A trailing dot is the root-anchored spelling of the same name and resolves to the same place, so
  // they are stripped here rather than added to each comparison below. Without it "localhost."
  // misses the equality test, "vault.internal." misses the suffix tests, and "database." picks up
  // the dot that the single-label test keys on, so the fully qualified form of every name this
  // function refuses walks straight through it.
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");

  // Bracketed IPv6 arrives with the brackets already stripped by URL, so the colon test catches it.
  if (host.includes(":") || /^[0-9.]+$/.test(host)) {
    return "Give a hostname rather than an IP address.";
  }
  /*
   * The cloud metadata endpoint, by name rather than by luck.
   *
   * `metadata.goog` is Google's own short alias for it, published beside `metadata.google.internal`,
   * and it carries a dot and none of the suffixes below, so it read as an ordinary vendor name. The
   * long spelling was refused only incidentally, by the `.internal` test.
   *
   * Asked of the list browsing already uses rather than a second copy here. That list holds the
   * aliases somebody has already had to think about, including the ones Alibaba and ECS answer on,
   * and a new alias added there should not have to be remembered here as well.
   */
  if (isNeverAllowedHostname(host)) {
    return "That address holds this deployment's own cloud credentials.";
  }
  if (host === "localhost" || host.endsWith(".localhost")) {
    return "That address is local to the deployment.";
  }
  if (
    host.endsWith(".internal") ||
    host.endsWith(".local") ||
    host.endsWith(".localdomain") ||
    // How a Kubernetes service is addressed from inside the cluster. It carries dots and none of
    // the suffixes above, so without this it reads as an ordinary vendor name.
    host.endsWith(".svc") ||
    !host.includes(".")
  ) {
    return "That address is not reachable from outside this network.";
  }

  return null;
}

/**
 * The same floor, plus the question a string cannot answer (#405, S-05).
 *
 * {@link customUrlRefusal} refuses a name that LOOKS internal. It cannot see that
 * `169.254.169.254.nip.io` is an ordinary public name that resolves to the metadata service, or
 * that `localtest.me` resolves to loopback. This asks the resolver and judges every answer, before
 * the URL is stored and before anything dials it.
 *
 * `allowPrivateHosts` stays the deliberate exception for a deployment that points Bots at its own
 * MCP server on purpose, and it short-circuits here exactly as it does for endpoints.
 */
export async function customUrlRefusalAsync(
  raw: string,
  options: {
    allowPrivateHosts?: boolean;
    resolve?: HostResolver;
  } = {},
): Promise<string | null> {
  const staticRefusal = customUrlRefusal(raw);
  if (staticRefusal) return staticRefusal;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "That is not a URL.";
  }
  /*
   * The same exception the static floor makes, for the same reason: a test or a developer running
   * an MCP server on this machine's loopback is admitted by `OPENBOT_ALLOW_LOOPBACK_MCP=1`, and the
   * resolver below would otherwise refuse the private ANSWER it gets back.
   */
  if (loopbackServerAdmitted(url)) return null;
  if (localHttpAdmitted(url)) {
    /*
     * THE ANSWER, NOT ONLY THE NAME (#594). `localhost` and `printer.local` are names; a name whose
     * DNS points at a public address is not the local server the rule is about. `unresolved` is not
     * a refusal here, for the same reason as below: the connection resolves again and pins.
     */
    const local = await resolvePublicHost(url.hostname, {
      allowLocalHttp: true,
      ...(options.resolve ? { resolve: options.resolve } : {}),
    });
    if (local.ok || local.unresolved) return null;
    return LOCAL_HTTP_PUBLIC_ANSWER_REFUSAL;
  }
  /*
   * A NAME THAT DOES NOT RESOLVE IS NOT A REFUSAL HERE (#405, S-05 review).
   *
   * This runs when an administrator saves a server, and a name whose DNS is momentarily down — or
   * which is only resolvable from the deployment's own network — is not evidence of anything. What
   * decides is the connection: it resolves again and pins the address, so a name that later points
   * at the metadata service is refused there. A private ANSWER is still refused here, which is the
   * useful early feedback.
   */
  const resolved = await resolvePublicHost(url.hostname, {
    ...options,
    ...(options.resolve ? { resolve: options.resolve } : {}),
  });
  if (resolved.ok || resolved.unresolved) return null;
  return resolved.reason;
}
