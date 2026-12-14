/** Where the last screen of the guided onboarding sends the person. */
export type OnboardingFinish =
  | { kind: "home" }
  | { kind: "apps" }
  /** The first request, already written, waiting in the agent's box; never sent from here. */
  | { kind: "conversation"; agentId: string; draft: string };
