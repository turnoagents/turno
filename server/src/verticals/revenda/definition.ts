import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import type { VerticalDefinition, VerticalPackageConfig } from "../types";
import { ageLeads, loadLeads } from "./leads";
import { executeRevendaApproval, revendaTools } from "./tools";

const VERTICAL_ID = "revenda";

/**
 * The vertical's own declaration, beside `agents.yaml` in the package. The Bot id and the lead file
 * live here rather than in a server environment variable, so a package is the whole vertical and a
 * second one is a package plus one definition.
 */
export function revendaPackageConfig(
  packageDirectory: string,
): VerticalPackageConfig | undefined {
  let raw: string;
  try {
    raw = readFileSync(resolve(packageDirectory, "vertical.yaml"), "utf8");
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const root = parsed as Record<string, unknown>;
  const value =
    root.vertical && typeof root.vertical === "object"
      ? (root.vertical as Record<string, unknown>)
      : root;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const botId = typeof value.bot_id === "string" ? value.bot_id.trim() : "";
  const leadsFile =
    typeof value.leads === "string" && value.leads.trim()
      ? value.leads.trim()
      : "leads.json";
  if (id !== VERTICAL_ID || !botId) return undefined;
  return { id, botId, leadsFile };
}

export function revendaDefinition(): VerticalDefinition {
  return {
    id: VERTICAL_ID,

    tools(input) {
      const config = revendaPackageConfig(input.packageDirectory);
      if (!config || input.botId !== config.botId) return [];
      return revendaTools({
        ...input,
        leadsFile: config.leadsFile,
      });
    },

    catalog(input) {
      const config = revendaPackageConfig(input.packageDirectory);
      if (!config) return [];
      return revendaTools({
        ...input,
        botId: config.botId,
        leadsFile: config.leadsFile,
      });
    },

    executeApproval(input) {
      const config = revendaPackageConfig(input.packageDirectory);
      if (!config || input.botId !== config.botId) return Promise.resolve(null);
      return executeRevendaApproval({
        ...input,
        leadsFile: config.leadsFile,
      });
    },

    async read(input) {
      const config = revendaPackageConfig(input.packageDirectory);
      if (!config) return null;
      const leads = ageLeads(
        loadLeads(input.packageDirectory, config.leadsFile),
        input.now,
      );
      const newest = await input.followups.lastFor(
        config.id,
        leads.map((lead) => lead.id),
      );
      return {
        vertical: config.id,
        generatedAt: input.now.toISOString(),
        leads: leads.map((lead) => {
          const followup = newest.get(lead.id);
          return {
            id: lead.id,
            name: lead.name,
            vehicle: lead.vehicle,
            channel: lead.channel,
            lastContactAt: lead.lastContactAt,
            daysSinceContact: lead.daysSinceContact,
            inactive: lead.inactive,
            lastFollowup: followup
              ? {
                  message: followup.message,
                  approvedBy: followup.approvedBy,
                  approvedByName: followup.approvedByName,
                  approvedAt: followup.approvedAt,
                }
              : null,
          };
        }),
      };
    },
  };
}
