/**
 * The onboarding answers that describe a person, not their workspace.
 *
 * Here rather than in the app or the server alone because both have to agree on the closed lists:
 * the screen draws one choice per value, and the server refuses anything else. A new value is a
 * new entry here, in the same change that draws it.
 */

export const PROFILE_MODES = ["solo", "company"] as const;
export type ProfileMode = (typeof PROFILE_MODES)[number];

/**
 * What the person says they work on. `other` is the escape hatch the onboarding card offers; it
 * carries no free text in this shape, so the server never stores prose nobody validated.
 */
export const FOCUS_AREAS = [
  "development",
  "marketing",
  "sales",
  "finance",
  "operations",
  "support",
  "other",
] as const;
export type FocusArea = (typeof FOCUS_AREAS)[number];

/**
 * Apps whose agents the person says they already use. `other` is the last card; an empty list is
 * "not using any yet", which is a different answer from `other` and needs no sentinel.
 */
export const AGENT_ORIGINS = [
  "openbot",
  "grok-bot",
  "chatgpt-dots",
  "openmausbot",
  "hermes",
  "openclaw",
  "agentes-chat",
  "other",
] as const;
export type AgentOrigin = (typeof AGENT_ORIGINS)[number];

/** The longest photo value the profile accepts: a data URL or a hosted URL, never bytes here. */
export const MAX_PROFILE_PHOTO_LENGTH = 1_000_000;
/** A generated avatar is a seed, not a picture. */
export const MAX_PROFILE_AVATAR_LENGTH = 100;

/**
 * The areas the guided onboarding offers. A key, not a label: the screen speaks both languages and
 * the server resolves the copy. `other` carries a short free text.
 */
export const ONBOARDING_AREAS = [
  "legal",
  "accounting",
  "healthcare",
  "real_estate",
  "retail",
  "agency",
  "consulting",
  "education",
  "engineering",
  "project_management",
  "other",
] as const;
export type OnboardingArea = (typeof ONBOARDING_AREAS)[number];

/**
 * What the first agents may help with. At most three, in the order the person picked them. `other`
 * is the escape hatch; its short text is optional.
 */
export const ONBOARDING_GOALS = [
  "customer_service",
  "payments",
  "calendar",
  "writing",
  "sales",
  "reports",
  "projects",
  "technical_documents",
  "other",
] as const;
export type OnboardingGoal = (typeof ONBOARDING_GOALS)[number];

/** The longest "other" text the profile accepts, for an area or a goal. */
export const MAX_ONBOARDING_OTHER_LENGTH = 80;
