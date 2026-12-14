import type {
  OnboardingArea,
  OnboardingGoal,
  ProfileMode,
} from "./onboarding-profile";

/** The language the script is resolved in: the two the product writes. */
export type OnboardingLocale = "pt-BR" | "en";

export type OnboardingProfileView = {
  name: string;
  mode: ProfileMode;
  area: OnboardingArea | null;
  areaOther: string | null;
  goals: OnboardingGoal[];
  goalOther: string | null;
  /** The area's label in the script's language; null without an area. */
  areaLabel: string | null;
  /** The goals' labels in the script's language, in the person's order. */
  goalLabels: string[];
};

/**
 * One agent the Turno suggests. `suggestionId` is the stable key the app sends back when creating
 * the marked ones; `templateId` is the ready-made agent it comes from.
 */
export type SuggestedAgent = {
  suggestionId: string;
  templateId: string;
  name: string;
  roleDescription: string;
  avatarSeed: string;
  selected: true;
};

export type ScriptAction = { id: string; label: string };

export type OnboardingScriptStep =
  | {
      id: "t1";
      kind: "intro";
      lines: string[];
      actions: ScriptAction[];
    }
  | {
      id: "t2";
      kind: "agents";
      lines: string[];
      agents: SuggestedAgent[];
      actions: ScriptAction[];
    }
  | {
      id: "t3";
      kind: "connect-ai";
      lines: string[];
      actions: ScriptAction[];
    }
  | {
      id: "t4";
      kind: "first-task";
      lines: string[];
      tasks: { suggestionId: string; agentName: string; text: string }[];
      actions: ScriptAction[];
    }
  | {
      id: "t5";
      kind: "approval";
      lines: string[];
      actions: ScriptAction[];
    }
  | {
      id: "t6";
      kind: "goodbye";
      lines: string[];
      actions: ScriptAction[];
    };

export type OnboardingScript = {
  locale: OnboardingLocale;
  profile: OnboardingProfileView;
  steps: OnboardingScriptStep[];
  /** The same list as `t2.agents`, for a caller that draws the cards before the step. */
  suggestedAgents: SuggestedAgent[];
};

export type CreateOnboardingAgentInput = {
  suggestionId: string;
  name: string;
  roleDescription: string;
};

export type CreatedOnboardingAgent = {
  suggestionId: string;
  id: string;
  name: string;
  title: string;
  roleDescription: string;
  avatarSeed: string;
};
