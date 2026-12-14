import type { OnboardingArea, OnboardingGoal } from "./profile";

/**
 * The words and the order of the three screens, kept apart from the screens so the tests can ask
 * "which goals come first for Engineering?" without drawing anything.
 */

export const ONBOARDING_AREAS: {
  id: OnboardingArea;
  label: string;
  /** The short question when somebody picks Other. */
  otherLabel: string;
}[] = [
  { id: "legal", label: "Legal", otherLabel: "Which area?" },
  { id: "accounting", label: "Accounting", otherLabel: "Which area?" },
  { id: "healthcare", label: "Healthcare/clinic", otherLabel: "Which area?" },
  { id: "real_estate", label: "Real estate", otherLabel: "Which area?" },
  { id: "retail", label: "Store/e-commerce", otherLabel: "Which area?" },
  { id: "agency", label: "Agency/marketing", otherLabel: "Which area?" },
  { id: "consulting", label: "Consulting", otherLabel: "Which area?" },
  { id: "education", label: "Education", otherLabel: "Which area?" },
  { id: "engineering", label: "Engineering", otherLabel: "Which area?" },
  {
    id: "project_management",
    label: "Project management",
    otherLabel: "Which area?",
  },
  { id: "other", label: "Something else", otherLabel: "Which area?" },
];

export const ONBOARDING_GOALS: { id: OnboardingGoal; label: string }[] = [
  { id: "customer_service", label: "Customer service" },
  { id: "payments", label: "Billing and payments" },
  { id: "calendar", label: "Calendar" },
  { id: "writing", label: "Writing" },
  { id: "sales", label: "Sales and proposals" },
  { id: "reports", label: "Reports" },
  { id: "projects", label: "Projects and deadlines" },
  { id: "technical_documents", label: "Technical documents" },
  { id: "other", label: "Something else" },
];

export const MAX_ONBOARDING_GOALS = 3;

/** The goals that lead for each area. Whatever is not here follows in the catalogue's order. */
const LEADING_GOALS: Record<OnboardingArea, OnboardingGoal[]> = {
  legal: ["customer_service", "calendar", "technical_documents"],
  accounting: ["payments", "reports", "customer_service"],
  healthcare: ["calendar", "customer_service", "payments"],
  real_estate: ["customer_service", "sales", "calendar"],
  retail: ["sales", "customer_service", "payments"],
  agency: ["sales", "writing", "reports"],
  consulting: ["writing", "reports", "sales"],
  education: ["customer_service", "calendar", "payments"],
  engineering: ["projects", "technical_documents", "reports"],
  project_management: ["projects", "technical_documents", "reports"],
  other: [],
};

/**
 * The chips in the order this area usually needs them: the two or three that lead, then the rest,
 * with Other last so it never pushes a real answer down.
 */
export function orderedGoals(
  area: OnboardingArea | null | undefined,
): OnboardingGoal[] {
  const leading = area ? LEADING_GOALS[area] : [];
  const rest = ONBOARDING_GOALS.map((goal) => goal.id).filter(
    (id) => !leading.includes(id),
  );
  return [...leading, ...rest];
}

export function areaLabel(id: OnboardingArea): string {
  return (
    ONBOARDING_AREAS.find((area) => area.id === id)?.label ??
    ONBOARDING_AREAS[ONBOARDING_AREAS.length - 1]?.label ??
    "Other"
  );
}

export function goalLabel(id: OnboardingGoal): string {
  return (
    ONBOARDING_GOALS.find((goal) => goal.id === id)?.label ??
    ONBOARDING_GOALS[ONBOARDING_GOALS.length - 1]?.label ??
    "Other"
  );
}

/** The goal a sentence uses when the person chose Other and wrote nothing. */
export function firstGoalLabel(
  goals: OnboardingGoal[],
  goalOther: string | null,
): string {
  const first = goals[0];
  if (!first) return "Other";
  if (first === "other" && goalOther?.trim()) return goalOther.trim();
  return goalLabel(first);
}

/**
 * The one selling sentence each plan gets from the area, before the plan's own facts. Solo and team
 * are separate because the promise is different: one sells the person's time back, the other sells
 * work that stays visible.
 */
export const AREA_PLAN_BENEFIT: Record<
  OnboardingArea,
  { solo: string; team: string }
> = {
  legal: {
    solo: "The office's deadlines and documents stay on track, without late nights.",
    team: "Every lawyer sees where each case stands, without asking in the group chat.",
  },
  accounting: {
    solo: "The month closes without you chasing everyone's spreadsheets.",
    team: "The team sees what is reconciled and what is still missing.",
  },
  healthcare: {
    solo: "The calendar and the confirmations move while you see patients.",
    team: "The front desk and the team see the same appointments and pending items.",
  },
  real_estate: {
    solo: "Enquiries answered on the spot, viewings booked without the rush.",
    team: "Every agent sees the team's leads and viewings.",
  },
  retail: {
    solo: "Orders, returns and abandoned carts without stopping the shop.",
    team: "Sales and support split the work with the same history.",
  },
  agency: {
    solo: "Each client's reports and posts ready for you to review.",
    team: "The team sees what each account has delivered and what is left.",
  },
  consulting: {
    solo: "Proposals, notes and reports ready before the next meeting.",
    team: "Each project's work stays visible to the team.",
  },
  education: {
    solo: "Enrolments, fees and student questions without a queue.",
    team: "Coordination and the office see the same pending items.",
  },
  engineering: {
    solo: "Budgets, technical reports and construction deadlines under control.",
    team: "The whole project in view, from budget to handover.",
  },
  project_management: {
    solo: "Deadlines, owners and pending items without a side spreadsheet.",
    team: "Each person sees what is with them and what comes next.",
  },
  other: {
    solo: "The work that repeats leaves your hands.",
    team: "The team sees what is done and what is left.",
  },
};

/** How the plan names itself. Money and audience are the product's facts, not a screen's. */
export const PLANS = {
  personal: {
    name: "Personal",
    price: "US$ 29",
    period: "/month",
    audience: "For one person",
  },
  team: {
    name: "Team",
    price: "US$ 49",
    period: "/month",
    audience: "Up to 5 people",
  },
  business: {
    name: "Business",
    price: "On request",
    period: "",
    audience: "Your company's own server",
  },
} as const;

export type PlanId = keyof typeof PLANS;
