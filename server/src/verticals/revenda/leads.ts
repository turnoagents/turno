import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The leads a demo dealership starts with. They are a fixture file in the vertical package, never a
 * customer's data: the store is read on every tool call, so editing the package changes the next
 * answer without a restart.
 */
export type RevendaLead = {
  id: string;
  name: string;
  vehicle: string;
  lastContactAt: string;
  channel: string;
};

export type AgedLead = RevendaLead & {
  daysSinceContact: number;
  inactive: boolean;
};

export type InactiveLead = AgedLead;

function isLead(value: unknown): value is RevendaLead {
  if (!value || typeof value !== "object") return false;
  const lead = value as Record<string, unknown>;
  return (
    typeof lead.id === "string" &&
    lead.id.trim().length > 0 &&
    typeof lead.name === "string" &&
    lead.name.trim().length > 0 &&
    typeof lead.vehicle === "string" &&
    lead.vehicle.trim().length > 0 &&
    typeof lead.lastContactAt === "string" &&
    !Number.isNaN(Date.parse(lead.lastContactAt)) &&
    typeof lead.channel === "string" &&
    lead.channel.trim().length > 0
  );
}

/** Every readable lead in the package, or none when the package has no fixture. */
export function loadLeads(
  packageDirectory: string,
  filename = "leads.json",
): RevendaLead[] {
  let raw: string;
  try {
    raw = readFileSync(resolve(packageDirectory, filename), "utf8");
  } catch {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isLead) : [];
  } catch {
    return [];
  }
}

/** Every lead with its age; the screen shows all of them and marks the stale ones. */
export function ageLeads(
  leads: readonly RevendaLead[],
  now: Date = new Date(),
  minimumDays = 30,
): AgedLead[] {
  const reference = now.getTime();
  return leads.map((lead) => {
    const daysSinceContact = Math.floor(
      (reference - Date.parse(lead.lastContactAt)) / 86_400_000,
    );
    return {
      ...lead,
      daysSinceContact,
      inactive: daysSinceContact >= minimumDays,
    };
  });
}

/** Leads whose last contact is at least `minimumDays` before `now`, most stale first. */
export function inactiveLeads(
  leads: readonly RevendaLead[],
  now: Date = new Date(),
  minimumDays = 30,
): InactiveLead[] {
  return ageLeads(leads, now, minimumDays)
    .filter((lead) => lead.inactive)
    .sort((left, right) => right.daysSinceContact - left.daysSinceContact);
}
