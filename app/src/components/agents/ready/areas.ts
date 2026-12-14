import type { AgentTemplate } from "@/lib/agents/templates";

/**
 * The tabs of "Agentes prontos", in the order the screen shows them. The server sends a key per
 * template (`area`); the words are English keys the screen translates, as the board's statuses are.
 * A key not listed here, or none at all, lands under "Other", so a package written before the field
 * still lists every agent.
 */
export const AREA_NAME: Record<string, string> = {
  sales: "Sales",
  support: "Support",
  engineering: "Engineering",
  marketing: "Marketing",
  ops: "Operations",
  people: "People",
  research: "Research",
};

export const OTHER_AREA = "other";
export const AREA_ORDER = [...Object.keys(AREA_NAME), OTHER_AREA] as const;

export function areaOf(template: Pick<AgentTemplate, "area">): string {
  return template.area && template.area in AREA_NAME
    ? template.area
    : OTHER_AREA;
}

/** The areas that have at least one template, in the screen's order. */
export function areasWith(templates: readonly AgentTemplate[]): string[] {
  const present = new Set(templates.map(areaOf));
  return AREA_ORDER.filter((area) => present.has(area));
}

const SPELLED: Record<string, string> = {
  github: "GitHub",
  gmail: "Gmail",
  hubspot: "HubSpot",
  "google-sheets": "Google Sheets",
  "google-calendar": "Google Calendar",
  "google-drive": "Google Drive",
  intercom: "Intercom",
  linear: "Linear",
  notion: "Notion",
  canva: "Canva",
  slack: "Slack",
};

/**
 * The name a person knows an app by, from the catalogue key a template lists ("gmail-mcp" is Gmail).
 * For the tooltip on a logo, the screen reader and the search: a key is not something to read.
 */
export function appLabel(key: string): string {
  const base = key.replace(/-mcp$/, "");
  return (
    SPELLED[base] ??
    base
      .split("-")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ")
  );
}

/** What the search matches: the agent's name, what it does, and the apps it works in. */
export function matchesSearch(template: AgentTemplate, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return [
    template.name,
    template.title,
    template.roleDescription,
    ...template.apps.flatMap((app) => [app, appLabel(app)]),
  ].some((text) => text.toLocaleLowerCase().includes(needle));
}
