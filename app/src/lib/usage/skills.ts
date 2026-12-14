import type {
  SkillUsageDays,
  SkillUsageResponse,
} from "@openbot/shared/skill-usage";
import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";

export const skillUsageKeys = {
  mine: (days: SkillUsageDays, agentId?: string | null) =>
    ["usage", "skills", "me", days, agentId ?? "all"] as const,
  admin: (days: SkillUsageDays, agentId?: string | null) =>
    ["usage", "skills", "admin", days, agentId ?? "all"] as const,
};

function queryString(days: SkillUsageDays, agentId?: string | null): string {
  const params = new URLSearchParams({ days: String(days) });
  if (agentId?.trim()) params.set("agentId", agentId.trim());
  return params.toString();
}

export const mySkillUsageQueryOptions = (
  days: SkillUsageDays = 7,
  agentId?: string | null,
) =>
  queryOptions({
    queryKey: skillUsageKeys.mine(days, agentId),
    queryFn: async (): Promise<SkillUsageResponse> =>
      (
        await client(`/api/usage/skills?${queryString(days, agentId)}`, {
          fallback: "Couldn't load usage by skill",
        })
      ).json(),
  });

export const adminSkillUsageQueryOptions = (
  days: SkillUsageDays = 7,
  agentId?: string | null,
) =>
  queryOptions({
    queryKey: skillUsageKeys.admin(days, agentId),
    queryFn: async (): Promise<SkillUsageResponse> =>
      (
        await client(`/api/admin/usage/skills?${queryString(days, agentId)}`, {
          fallback: "Couldn't load company usage by skill",
        })
      ).json(),
  });
