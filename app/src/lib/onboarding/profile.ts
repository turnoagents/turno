import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { authKeys } from "@/lib/auth/queries";
import { ClientError, tryClient } from "@/lib/client";

/**
 * The answers the guided onboarding keeps about the person, as the server stores them.
 *
 * The shape is the server's, not this screen's: one profile holds the name, whether they work alone
 * or with a team, the area, and up to three goals. A value the server has never seen is null (area)
 * or an empty list (goals), never a guess made here.
 */
export type OnboardingMode = "solo" | "company";

export type OnboardingArea =
  | "legal"
  | "accounting"
  | "healthcare"
  | "real_estate"
  | "retail"
  | "agency"
  | "consulting"
  | "education"
  | "engineering"
  | "project_management"
  | "other";

export type OnboardingGoal =
  | "customer_service"
  | "payments"
  | "calendar"
  | "writing"
  | "sales"
  | "reports"
  | "projects"
  | "technical_documents"
  | "other";

export type OnboardingProfile = {
  name: string;
  mode: OnboardingMode;
  area: OnboardingArea | null;
  areaOther: string | null;
  goals: OnboardingGoal[];
  goalOther: string | null;
};

export type OnboardingProfilePatch = Partial<OnboardingProfile>;

export const onboardingKeys = {
  all: ["onboarding"] as const,
  profile: () => [...onboardingKeys.all, "profile"] as const,
  script: (locale: string) =>
    [...onboardingKeys.all, "script", locale] as const,
};

/** Whether a body really carries a profile, rather than an older server's empty answer. */
export function isOnboardingProfile(
  value: unknown,
): value is OnboardingProfile {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { name?: unknown }).name === "string" &&
    Array.isArray((value as { goals?: unknown }).goals)
  );
}

/**
 * The profile, or null on a server that does not have the guided onboarding yet.
 *
 * Null is a feature-detection answer, not an error: the app then opens the first run it had before
 * this screen existed. A body without a profile is the same as a 404, because an older server's
 * catch-all answers `{}` with a 200.
 */
export function onboardingProfileQueryOptions() {
  return queryOptions({
    queryKey: onboardingKeys.profile(),
    staleTime: 0,
    queryFn: async (): Promise<OnboardingProfile | null> => {
      const response = await tryClient("/api/onboarding/profile");
      if (response.status === 404) return null;
      if (!response.ok) {
        throw new ClientError(response.status, "Couldn't load your answers.");
      }
      const body = (await response.json().catch(() => null)) as {
        profile?: unknown;
      } | null;
      return isOnboardingProfile(body?.profile) ? body.profile : null;
    },
  });
}

/**
 * Saves the answers. The server takes a partial profile, so each screen sends only what it owns and
 * nobody overwrites an answer another screen did not touch.
 */
export function updateOnboardingProfileMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (
      patch: OnboardingProfilePatch,
    ): Promise<OnboardingProfile> => {
      const response = await tryClient("/api/onboarding/profile", {
        method: "PUT",
        body: patch,
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new ClientError(
          response.status,
          body?.error ?? "Couldn't save your answers.",
          body,
        );
      }
      const body = (await response.json()) as { profile: OnboardingProfile };
      return body.profile;
    },
    onSuccess: (profile) => {
      queryClient.setQueryData(onboardingKeys.profile(), profile);
      // The name is also the person's name on every other screen, so the header it comes from has to
      // be refreshed in the same move.
      void queryClient.invalidateQueries({
        queryKey: authKeys.currentUser(),
        refetchType: "all",
      });
    },
  });
}
