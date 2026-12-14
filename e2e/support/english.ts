/**
 * A small English-UI checker for the main Admin and Settings routes.
 *
 * It reads visible text (`innerText`) plus the attributes a screen reader and a keyboard user see:
 * `aria-label`, `title`, `placeholder` and `alt`. It removes proper nouns and the technical terms
 * the product deliberately keeps in English (service names, API, MCP, model families), and then
 * fails when a word from `ENGLISH_WORDS` appears. The list is deliberately made of English function words and
 * UI verbs, not every English word: Portuguese itself uses "app", "site", "email", "status",
 * "tokens" and "cache", and a checker that flags those would be noise.
 *
 * KNOWN_EXCEPTIONS is a baseline, not a permission: it holds the residuals already reported in
 * Q-SET-ADM-3 and assigned to Pixel. Anything new outside those exact phrases fails. When Pixel
 * fixes one, the entry can be deleted; the checker does not start failing because a known string
 * disappeared.
 */
export const ENGLISH_WORDS = [
  "the",
  "and",
  "with",
  "from",
  "this",
  "that",
  "these",
  "those",
  "your",
  "you",
  "our",
  "their",
  "save",
  "cancel",
  "delete",
  "remove",
  "edit",
  "search",
  "browse",
  "back",
  "next",
  "previous",
  "loading",
  "error",
  "failed",
  "success",
  "available",
  "unavailable",
  "connected",
  "disconnected",
  "enabled",
  "disabled",
  "default",
  "current",
  "older",
  "newer",
  "newest",
  "today",
  "yesterday",
  "usage",
  "prices",
  "costs",
  "limit",
  "limits",
  "amount",
  "rate",
  "exchange",
  "dollar",
  "provider",
  "model",
  "models",
  "plan",
  "key",
  "keys",
  "secret",
  "credentials",
  "identity",
  "permissions",
  "people",
  "members",
  "admin",
  "administrator",
  "organization",
  "workspace",
  "project",
  "projects",
  "conversation",
  "conversations",
  "channel",
  "channels",
  "browser",
  "browsers",
  "computer",
  "computers",
  "learning",
  "memory",
  "notification",
  "notifications",
  "approval",
  "approvals",
  "rule",
  "rules",
  "boundary",
  "boundaries",
  "audit",
  "outcome",
  "decision",
  "blocked",
  "allowed",
  "what",
  "would",
  "happen",
  "check",
  "verify",
  "ask",
  "question",
  "answer",
  "new",
  "old",
  "open",
  "close",
  "add",
  "create",
  "confirm",
  "continue",
  "finish",
  "start",
  "stop",
  "retry",
] as const;

/** Proper nouns, service names and technical terms the interface keeps as written. */
const ALLOWED_TERMS = [
  "Parallel Search (API key)",
  "Parallel Search",
  "Exa Search (API key)",
  "Exa Search",
  "Firecrawl (API key)",
  "Firecrawl",
  "Google Drive",
  "Google Gemini",
  "Microsoft Teams",
  "OpenID Connect",
  "OpenTelemetry",
  "models.dev",
  "JSON Schema",
  "GPT-6 Astra",
  "GPT-6 Luna",
  "GPT-6 Sol",
  "GPT-6.1 Terra",
  "GPT-6.1-Sol",
  "API key",
  "xAI Grok",
  "Anthropic",
  "ChatGPT",
  "OpenAI",
  "Gemini",
  "Google",
  "Microsoft",
  "Slack",
  "Teams",
  "Notion",
  // Connector brand names from the 12/11 catalogue that read like English words.
  "Search Atlas",
  "You.com",
  // "Close" is also the Close sales CRM in the connector catalogue.
  "Close",
  "Routines",
  "Claude",
  "Resend",
  "OpenBot",
  "openbot",
  "Hermes",
  "CopilotKit",
  "WhatsApp",
  "Telegram",
  "SAML",
  "SCIM",
  "SSO",
  "MCP",
  "API",
  "HTML",
  "CSS",
  "JavaScript",
  "US$",
  "SIEM",
  "PKCE",
  "OAuth",
  "xAI",
];

/**
 * Exact residuals already reported in Q-SET-ADM-3. They are removed before the word scan, so a
 * new English string still fails; these exact strings do not.
 */
const KNOWN_EXCEPTIONS: Record<string, string[]> = {
  "/admin/plugins": [
    "Public-web search and extraction using this deployment's Parallel API key.",
    "Public-web search and page reading using this deployment's Exa API key.",
    "Public-web search and page scraping using this deployment's Firecrawl API key.",
    "Browse apps",
    "builtin://routines",
  ],
  "/admin/audit": [
    "newest first",
    /*
     * The raw event codes shown in the title attribute. They are the audit trail's stable ids, not
     * UI copy; the visible label next to them is translated.
     */
    "computer.isolation_loaded",
    "computer.policy_loaded",
  ],
  /* The container-id example is a slug, not English copy. */
  "/admin/learning": ["support-learning"],
  // "admin" is the Portuguese shorthand the screen itself uses; the checker's rule about the menu's
  // "Admin" does not cover a sentence that says "pelo admin" (#700).
  "/settings/approvals": [
    "Regras da equipe e tipos fechados pelo admin aparecem aqui, travados.",
  ],
};

/**
 * Residuals that are the same on every route. The model picker's aria-label is hardcoded English in
 * `app/src/components/channels/composer/model-picker.tsx` (Pixel's component); it is listed for the
 * owner and kept here so the suite stays green until the label is translated. "Model:" also covers
 * the first frame, before the catalogue names a model.
 */
const KNOWN_ANYWHERE: string[] = [];

function stripAnywhere(text: string): string {
  return KNOWN_ANYWHERE.reduce(
    (next, phrase) => next.replaceAll(phrase, " "),
    text,
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripKnown(text: string, route: string): string {
  let next = text;
  for (const phrase of KNOWN_EXCEPTIONS[route] ?? []) {
    next = next.replace(new RegExp(escapeRegExp(phrase), "gi"), " ");
  }
  if (route === "/admin/plugins") {
    // The three API-key plugin descriptions are the known residual. Match the family, not the
    // apostrophe, so a typographic quote does not turn the checker into a false failure.
    next = next.replace(/^Public-web search.*$/gm, " ");
    /*
     * A VENDOR'S OWN ERROR, shown raw when a probe answers an MCP error code (#700). It is server
     * output, not UI copy; the screen has no sentence of its own for this code. Kept as a known
     * residual, not translated here: the fix belongs to the plugin error surface.
     */
    next = next.replace(/^The vendor answered -?\d+\.$/gm, " ");
  }
  // English month abbreviation in the Audit date. The Portuguese header is "Quando".
  if (route === "/admin/audit") {
    next = next.replace(/\bNov\b/g, " ");
  }
  return next;
}

/**
 * "Admin" is the menu's short name, not an English word: the pt-BR UI writes cross-links as
 * "Admin › Uso e custos" (the translation table does the same). Allow it only immediately before
 * the breadcrumb separator, so the rest of the link is still scanned.
 */
function stripBreadcrumbName(text: string): string {
  return text.replace(/\bAdmin\s*›/gi, " ");
}

function stripAllowed(text: string): string {
  const terms = [...ALLOWED_TERMS].sort((a, b) => b.length - a.length);
  return terms.reduce(
    (next, term) => next.replaceAll(new RegExp(escapeRegExp(term), "gi"), " "),
    text,
  );
}

export type EnglishViolation = {
  line: string;
  words: string[];
};

export function findEnglish(text: string, route: string): EnglishViolation[] {
  const stripped = stripAllowed(
    stripAnywhere(stripBreadcrumbName(stripKnown(text, route))),
  );
  const violations: EnglishViolation[] = [];
  for (const rawLine of stripped.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const words = line.toLowerCase().match(/\b[a-z]+\b/g) ?? [];
    const found = [...new Set(words)].filter((word) =>
      (ENGLISH_WORDS as readonly string[]).includes(word),
    );
    if (found.length > 0) {
      violations.push({ line: line.slice(0, 160), words: found });
    }
  }
  return violations;
}
