import type {
  SkillPrivacyPreviewResponse,
  SkillShareMode,
} from "@openbot/shared/skill-privacy";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client } from "@/lib/client";

export const skillPrivacyKeys = {
  preview: (name: string) => ["learning", "skill-privacy", name] as const,
};

export const skillPrivacyPreviewQueryOptions = (name: string) =>
  queryOptions({
    queryKey: skillPrivacyKeys.preview(name),
    queryFn: async (): Promise<
      { name: string } & SkillPrivacyPreviewResponse
    > =>
      (
        await client(
          `/api/settings/learning/skills/${encodeURIComponent(name)}/privacy-preview`,
          { fallback: "Couldn't check this skill for private details" },
        )
      ).json(),
    enabled: Boolean(name),
  });

export const openSkillWithPrivacyMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async (input: {
      name: string;
      open: boolean;
      confirm?: SkillShareMode;
    }) =>
      (
        await client(
          `/api/settings/learning/skills/${encodeURIComponent(input.name)}`,
          {
            method: "PUT",
            body: {
              open: input.open,
              ...(input.confirm ? { confirm: input.confirm } : {}),
            },
            fallback: "Couldn't update skill sharing",
          },
        )
      ).json(),
    onSuccess: (_, { name }) =>
      queryClient.invalidateQueries({
        queryKey: skillPrivacyKeys.preview(name),
      }),
  });
