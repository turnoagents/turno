import { queryOptions } from "@tanstack/react-query";
import type {
  AutomationAction,
  AutomationFilter,
  AutomationRecord,
  AutomationRunRecord,
  AutomationStatsToday,
  AutomationTriggerType,
  TriggerCatalogEntry,
} from "../../../../shared/automations";
import { ClientError, tryClient } from "@/lib/client";

export const automationKeys = {
  all: ["automations"] as const,
  triggers: ["automations", "triggers"] as const,
  runs: (id: string) => ["automations", id, "runs"] as const,
};

export function automationTriggersQueryOptions() {
  return queryOptions({
    queryKey: automationKeys.triggers,
    queryFn: async (): Promise<TriggerCatalogEntry[]> => {
      const response = await tryClient("/api/automations/triggers");
      if (!response.ok)
        throw new ClientError(response.status, "automation_triggers");
      const body = (await response.json()) as {
        triggers: TriggerCatalogEntry[];
      };
      return body.triggers;
    },
  });
}

export function automationsQueryOptions() {
  return queryOptions({
    queryKey: automationKeys.all,
    queryFn: async (): Promise<
      Array<AutomationRecord & { stats: AutomationStatsToday }>
    > => {
      const response = await tryClient("/api/automations");
      if (!response.ok) throw new ClientError(response.status, "automations");
      const body = (await response.json()) as {
        automations: Array<AutomationRecord & { stats: AutomationStatsToday }>;
      };
      return body.automations;
    },
  });
}

export async function createAutomation(input: {
  name: string;
  projectId?: string | null;
  triggerType: AutomationTriggerType;
  filter?: AutomationFilter;
  actions: AutomationAction[];
}): Promise<AutomationRecord> {
  const response = await tryClient("/api/automations", {
    method: "POST",
    body: input,
  });
  if (!response.ok) throw new ClientError(response.status, "create_automation");
  return ((await response.json()) as { automation: AutomationRecord })
    .automation;
}

export async function toggleAutomationEnabled(
  id: string,
  enabled: boolean,
): Promise<AutomationRecord> {
  const response = await tryClient(
    `/api/automations/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: { enabled },
    },
  );
  if (!response.ok) throw new ClientError(response.status, "toggle_automation");
  return ((await response.json()) as { automation: AutomationRecord })
    .automation;
}

export function automationRunsQueryOptions(id: string) {
  return queryOptions({
    queryKey: automationKeys.runs(id),
    queryFn: async (): Promise<{
      runs: AutomationRunRecord[];
      stats: AutomationStatsToday;
    }> => {
      const response = await tryClient(
        `/api/automations/${encodeURIComponent(id)}/runs`,
      );
      if (!response.ok)
        throw new ClientError(response.status, "automation_runs");
      return (await response.json()) as {
        runs: AutomationRunRecord[];
        stats: AutomationStatsToday;
      };
    },
  });
}
