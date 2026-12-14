import {
  EMPTY_ONBOARDING_ABOUT,
  type OnboardingAboutInput,
  type OnboardingAboutProfile,
} from "@openbot/shared/about-you";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { tryClient } from "@/lib/client";

const onboardingAboutKeys = {
  all: ["onboarding", "about"] as const,
};

export function onboardingAboutQueryOptions() {
  return queryOptions({
    queryKey: onboardingAboutKeys.all,
    queryFn: async (): Promise<OnboardingAboutProfile> => {
      const response = await tryClient("/api/onboarding/about");
      if (response.status === 404 || !response.ok) {
        return { ...EMPTY_ONBOARDING_ABOUT };
      }
      const body = (await response.json().catch(() => null)) as {
        about?: OnboardingAboutProfile;
      } | null;
      return body?.about ?? { ...EMPTY_ONBOARDING_ABOUT };
    },
    staleTime: 60_000,
    retry: false,
  });
}

export function saveOnboardingAboutMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (
      input: OnboardingAboutInput,
    ): Promise<OnboardingAboutProfile> => {
      const response = await tryClient("/api/onboarding/about", {
        method: "PUT",
        body: input,
      });
      if (!response.ok) {
        throw new Error("Couldn't save your answers.");
      }
      const body = (await response.json().catch(() => null)) as {
        about?: OnboardingAboutProfile;
      } | null;
      return body?.about ?? { ...EMPTY_ONBOARDING_ABOUT };
    },
    onSuccess: (about) => {
      queryClient.setQueryData(onboardingAboutKeys.all, about);
    },
  });
}
