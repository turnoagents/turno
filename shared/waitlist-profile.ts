/**
 * What the site's optional second step asks, in one place (#615).
 *
 * The site sends these slugs and the server checks them; the admin screen draws them and filters
 * by them. One closed list, so a value the site adds cannot be accepted by one side and unknown to
 * the other. Every value is a slug with no space or accent, and the labels beside them are what a
 * person reads, translated by the app (`t(label)`), never stored.
 */

/** Who the agents are for. */
export const WAITLIST_PROFILES = [
  "so-eu",
  "equipe-2-10",
  "empresa-11-50",
  "mais-50",
] as const;

/** The area the person works in. */
export const WAITLIST_AREAS = [
  "engenharia",
  "marketing",
  "vendas",
  "atendimento",
  "financas",
  "operacoes",
  "outra",
] as const;

/**
 * What the person wants the agents to take over first: at most three.
 *
 * The slugs are the site's own case pages (`site/caso-*.html`), because that is where the person
 * read about the job before signing up. `codigo` is the one case the site was asked to add with
 * this form; the industry pages (clinics, law firms, agencies) are who the person is, not what the
 * agents do, and they are not offered here.
 */
export const WAITLIST_OBJECTIVES = [
  "relatorios",
  "atendimento-whatsapp",
  "agenda-reunioes",
  "cobranca",
  "suporte-interno",
  "comercial",
  "marketing",
  "codigo",
] as const;

/** The AI the person already pays for. */
export const WAITLIST_AI = [
  "chatgpt",
  "claude",
  "gemini",
  "nenhuma",
  "outra",
] as const;

/** How the person found Turno. */
export const WAITLIST_CHANNELS = [
  "linkedin",
  "x",
  "indicacao",
  "outro",
] as const;

/** The free-text field's ceiling, in characters. */
export const WAITLIST_NOTE_MAX = 500;

/** At most this many objectives, as the form offers. */
export const WAITLIST_OBJECTIVES_MAX = 3;

/** The longest UTM value kept; the site's own links are far shorter. */
export const WAITLIST_UTM_MAX = 120;

/** `utm_content` names one post (`li-01-manifesto`), so it needs less room than a campaign name. */
export const WAITLIST_UTM_CONTENT_MAX = 80;

export type WaitlistProfile = (typeof WAITLIST_PROFILES)[number];
export type WaitlistArea = (typeof WAITLIST_AREAS)[number];
export type WaitlistObjective = (typeof WAITLIST_OBJECTIVES)[number];
export type WaitlistAi = (typeof WAITLIST_AI)[number];
export type WaitlistChannel = (typeof WAITLIST_CHANNELS)[number];

/** The words a person reads for each slug. The app translates them; the server never does. */
export const WAITLIST_PROFILE_LABELS: Record<WaitlistProfile, string> = {
  "so-eu": "Just me",
  "equipe-2-10": "A team of 2–10",
  "empresa-11-50": "A company of 11–50",
  "mais-50": "More than 50",
};

export const WAITLIST_AREA_LABELS: Record<WaitlistArea, string> = {
  engenharia: "Engineering",
  marketing: "Marketing",
  vendas: "Sales",
  atendimento: "Support",
  financas: "Finance",
  operacoes: "Operations",
  // Distinct from the channel's and the AI's "Other": Portuguese agrees with the noun it answers
  // ("Outra área", "Outro canal", "Outra IA"), and one English key cannot be three.
  outra: "Other area",
};

export const WAITLIST_OBJECTIVE_LABELS: Record<WaitlistObjective, string> = {
  relatorios: "Reports",
  "atendimento-whatsapp": "WhatsApp support",
  "agenda-reunioes": "Meeting scheduling",
  cobranca: "Billing",
  "suporte-interno": "Internal support",
  comercial: "Sales",
  marketing: "Marketing",
  codigo: "Code",
};

export const WAITLIST_AI_LABELS: Record<WaitlistAi, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
  // "No AI" rather than "None": Portuguese agrees with "IA", and the catalogue already maps
  // "None" to the masculine "Nenhum" for other screens.
  nenhuma: "No AI",
  outra: "Other AI",
};

export const WAITLIST_CHANNEL_LABELS: Record<WaitlistChannel, string> = {
  linkedin: "LinkedIn",
  x: "X",
  indicacao: "A referral",
  outro: "Other",
};

/** Whether `value` is one of `list`, in the words the type guard needs. */
export function isOneOf<T extends string>(
  list: readonly T[],
  value: unknown,
): value is T {
  return (
    typeof value === "string" && (list as readonly string[]).includes(value)
  );
}

/**
 * The label for a stored slug, or the slug itself for a row written before the list existed.
 *
 * The admin screen reads rows from before #615 and rows the site will send after it in the same
 * table; a value it does not know is shown as it stands rather than hidden behind "Unknown".
 */
export function waitlistChoiceLabel(
  labels: Record<string, string>,
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  return labels[value] ?? value;
}
