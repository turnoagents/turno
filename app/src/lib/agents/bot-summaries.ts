import i18n from "@/i18n";

/**
 * The current answer each "Settings for this Bot" row states, computed from its query on every
 * render so it updates itself when the page behind it changes something.
 */

/** The unit words in Portuguese, one and many; English is whatever the caller passed. */
const PT_UNITS: Record<string, readonly [string, string]> = {
  active: ["ativa", "ativas"],
  rule: ["regra", "regras"],
  routine: ["rotina", "rotinas"],
  skill: ["habilidade", "habilidades"],
  app: ["app", "apps"],
  base: ["base", "bases"],
  source: ["fonte", "fontes"],
};

export function countLabel(
  count: number,
  one: string,
  many: string,
  none: string,
): string {
  if (count === 0) return none ? i18n.t(none) : "";
  const unit = count === 1 ? one : many;
  const pt =
    i18n.language === "pt-BR" ? PT_UNITS[unit.replace(/s$/, "")] : undefined;
  if (pt) return `${count} ${count === 1 ? pt[0] : pt[1]}`;
  return `${count} ${unit}`;
}

export function accessSummary(skills: number, apps: number): string {
  const parts = [
    skills ? countLabel(skills, "skill", "skills", "") : "",
    apps ? countLabel(apps, "app", "apps", "") : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : i18n.t("Nothing granted");
}

/**
 * Who else can use it. Publishing and visibility are separate records: a public Bot nobody published
 * is still open to everyone in the deployment.
 */
export function sharingSummary(
  published: { audience: "team" | "people" } | undefined,
  visibility: "public" | "private",
): string {
  if (!published) {
    return visibility === "public"
      ? i18n.t("Everyone (public)")
      : i18n.t("Not shared");
  }
  return published.audience === "team"
    ? i18n.t("Whole team")
    : i18n.t("Specific people and groups");
}

/**
 * Where it runs. The personal edition names what runs it when OpenBot knows: its one person
 * picked that harness at setup, and the address is the container OpenBot started for it, which
 * means nothing to them. A team deployment shows the address, which an admin or owner gave it.
 */
export function setupSummary(
  agent: {
    builtIn: boolean;
    endpoint: string | null;
    framework?: string;
  },
  edition: "team" | "personal" = "team",
): string {
  if (agent.builtIn || !agent.endpoint) return i18n.t("Built in");
  if (edition === "personal" && agent.framework)
    return i18n.t("Runs on {{name}}", { name: agent.framework });
  try {
    return new URL(agent.endpoint).host;
  } catch {
    return agent.endpoint;
  }
}

const TRANSPORT_LABEL: Record<string, string> = {
  slack: "Slack",
  teams: "Microsoft Teams",
  sms: "SMS",
};

/** Where this Bot's conversations continue outside OpenBot, each place once. */
export function reachSummary(transports: readonly string[]): string {
  const places = [...new Set(transports)]
    .map((transport) => TRANSPORT_LABEL[transport] ?? transport)
    .sort((a, b) => a.localeCompare(b));
  return places.length ? places.join(", ") : i18n.t("Only in OpenBot");
}

/** The start of what the Bot is told, one line; "Empty" when it is told nothing. */
export function instructionsSummary(text: string | null | undefined): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  if (!flat) return i18n.t("Empty");
  return flat.length > 32 ? `${flat.slice(0, 32).trimEnd()}…` : flat;
}

/** What the Bot has kept, by count. */
export function savedSummary(count: number): string {
  return count === 0
    ? i18n.t("Nothing saved")
    : i18n.t("{{count}} saved", { count });
}

/** The apps feeding this Bot facts, and whether it checks in on them. */
export function memorySummary(sources: number, research: boolean): string {
  const parts = [
    sources ? countLabel(sources, "source", "sources", "") : "",
    research ? (sources ? i18n.t("check-ins on") : i18n.t("Check-ins on")) : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : i18n.t("Nothing connected");
}
