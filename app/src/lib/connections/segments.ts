/**
 * The segments the Connections screen groups apps by.
 *
 * WHERE THE GROUP COMES FROM. The catalogue already publishes one, in the provider's own words
 * ("Development and hosting", "Sales and CRM"), and the server sends it with every catalogue entry.
 * That is the group a person chooses by, so it is the one drawn; this file only supplies a fallback
 * for the handful of apps the catalogue publishes no group for, and it never renames a group the
 * provider named.
 *
 * THE FALLBACK IS A MAP, NOT A SECOND VOCABULARY. Its values are the catalogue's own group names, so
 * an app without a group joins a segment somebody else already has instead of inventing a synonym
 * beside it ("Search" next to "Web search and data" would split one shelf into two). The last resort
 * is "Others", which is honest: an app the broker directory carries and the curated catalogue has
 * never described has no group we can claim to know.
 *
 * GRAMMAR OF A KEY. The same app reaches this screen under three spellings: `gmail-mcp` from the
 * catalogue, `composio-gmail` from a brokered server row, `gmail` from a linked account. They are the
 * same app and must land on the same shelf, so every lookup normalises first.
 *
 * THE GROUP IS SAID IN THE CATALOGUE'S OWN WORDS, untranslated. The screen translates the heading at
 * the point it draws it, so grouping and sorting do not change with the interface language.
 */

/** The group an app lands in when neither the catalogue nor this file knows one. */
export const OTHER_SEGMENT = "Others";

/**
 * The catalogue's own group for an app that publishes none.
 *
 * Every value is a group the catalogue already uses elsewhere, translated in the same catalogue, so
 * the screen has one vocabulary rather than two.
 */
const SEGMENT_BY_APP: Record<string, string> = {
  // Free search providers: the catalogue ships them with `category: null`.
  parallel: "Web search and data",
  exa: "Web search and data",
  firecrawl: "Web search and data",
  // A first-party capability, not an account: no catalogue group either.
  routines: "Automation",
  // The linked accounts are rows of their own and have no catalogue entry to take a group from.
  github: "Development and hosting",
  slack: "Communication",

  /*
   * APPS FROM A BROKER'S DIRECTORY. The broker publishes categories and this deployment does not
   * store them, so an app enabled from that directory arrives with no group. These are the ones a
   * person is most likely to enable, under the same names the catalogue already uses; anything left
   * over still lands in "Others" rather than in a segment invented for it.
   */
  airtable: "Documents and knowledge",
  asana: "Tasks and projects",
  confluence: "Documents and knowledge",
  discord: "Communication",
  figma: "Design and creative",
  "google-docs": "Documents and knowledge",
  "google-slides": "Documents and knowledge",
  jira: "Tasks and projects",
  "microsoft-outlook": "Email, calendar and meetings",
  "microsoft-teams": "Communication",
  salesforce: "Sales and CRM",
  telegram: "Communication",
  whatsapp: "Communication",
  "google-calendar": "Email, calendar and meetings",
  "google-drive": "Documents and knowledge",
  "google-sheets": "Documents and knowledge",
  "google-mail": "Email, calendar and meetings",
  gmail: "Email, calendar and meetings",
  zoom: "Email, calendar and meetings",
  trello: "Tasks and projects",
  monday: "Tasks and projects",
  clickup: "Tasks and projects",
  todoist: "Tasks and projects",
  bitbucket: "Development and hosting",
  vercel: "Development and hosting",
  netlify: "Development and hosting",
  supabase: "Development and hosting",
  render: "Development and hosting",
  railway: "Development and hosting",
  docker: "Development and hosting",
  aws: "Development and hosting",
  azure: "Development and hosting",
  "google-cloud": "Development and hosting",
  dropbox: "Documents and knowledge",
  box: "Documents and knowledge",
  onedrive: "Documents and knowledge",
  stripe: "Finance and payments",
  quickbooks: "Finance and payments",
  xero: "Finance and payments",
  wise: "Finance and payments",
  shopify: "Sales and CRM",
  hubspot: "Sales and CRM",
  pipedrive: "Sales and CRM",
  zendesk: "Customer support",
  intercom: "Customer support",
  freshdesk: "Customer support",
  mailchimp: "Marketing and SEO",
  "google-ads": "Marketing and SEO",
  facebook: "Marketing and SEO",
  instagram: "Marketing and SEO",
  linkedin: "Marketing and SEO",
  twitter: "Marketing and SEO",
  x: "Marketing and SEO",
  youtube: "Marketing and SEO",
  tiktok: "Marketing and SEO",
  pinterest: "Marketing and SEO",
  reddit: "Marketing and SEO",
  medium: "Marketing and SEO",
  wordpress: "Development and hosting",
  webflow: "Design and creative",
  canva: "Design and creative",
  miro: "Design and creative",
  figjam: "Design and creative",
  loom: "Design and creative",
  vimeo: "Design and creative",
};

/**
 * The app a key names, without the broker's prefix or the catalogue's own suffixes.
 *
 * `composio-gmail`, `gmail-mcp` and `gmail` are one app; so are `exa` and `exa-authenticated`, which
 * are one vendor's two ways of being reached. Lowercasing and the `_`/space folding keep a vendor's
 * own spelling from making another.
 */
export function appKeyOf(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .replace(/^(?:composio|arcade)-/, "")
    .replace(/-(?:mcp|authenticated)$/, "")
    .replace(/[\s_]+/g, "-");
}

/** One app as this file sees it: an identity and, when the caller has it, the provider's group. */
export type Segmentable = {
  key: string;
  category?: string | null;
};

/** Where an app sits. The provider's group wins whenever there is one. */
export function segmentOf(app: Segmentable): string {
  const category = app.category?.trim();
  if (category) return category;
  return SEGMENT_BY_APP[appKeyOf(app.key)] ?? OTHER_SEGMENT;
}

/**
 * The catalogue's groups by normalised app key, for the rows that carry no catalogue entry of their
 * own — a brokered server row says `composio-gmail` and knows nothing about groups.
 */
export function segmentIndex(catalogue: Segmentable[]): Map<string, string> {
  const byApp = new Map<string, string>();
  for (const entry of catalogue) {
    const category = entry.category?.trim();
    if (category) byApp.set(appKeyOf(entry.key), category);
  }
  return byApp;
}

/** One segment: its catalogue name and the apps in it, in the order they were given. */
export type Segment<T> = {
  key: string;
  apps: T[];
};

/**
 * The shelves a person on their own machine looks for first, in this order: where the mail and the
 * calendar are, where the documents are, where the tasks are. The catalogue's biggest shelf is
 * "Development and hosting", which is not what a first day asks for (BETA-UX-2 #8).
 */
export const PERSONAL_FIRST_SEGMENTS = [
  "Email, calendar and meetings",
  "Documents and knowledge",
  "Tasks and projects",
] as const;

/**
 * The apps grouped by segment, most populated first, then by name. The segments named in `first`
 * come ahead of the rest, in the order given, when they have any app; the rest keep their order.
 *
 * DEDUPLICATED BY EXACT KEY, which is the caller's rule rather than an identity rule: the screen
 * already builds one list in which an app is drawn once, and collapsing `gmail-mcp` into
 * `composio-gmail` here would hide an entry somebody could still connect. Normalisation is for
 * finding a segment, never for deciding that two rows are one.
 */
export function groupBySegment<T extends Segmentable>(
  apps: T[],
  first: readonly string[] = [],
): Segment<T>[] {
  const groups = new Map<string, T[]>();
  const seen = new Set<string>();
  for (const app of apps) {
    if (seen.has(app.key)) continue;
    seen.add(app.key);
    const segment = segmentOf(app);
    groups.set(segment, [...(groups.get(segment) ?? []), app]);
  }
  return [...groups]
    .map(([key, list]) => ({ key, apps: list }))
    .sort((a, b) => {
      const rank = (key: string) => {
        const at = first.indexOf(key);
        return at === -1 ? first.length : at;
      };
      return (
        rank(a.key) - rank(b.key) ||
        b.apps.length - a.apps.length ||
        a.key.localeCompare(b.key)
      );
    });
}
