import i18n from "@/i18n";

/**
 * Turno for Business, on our own site, in the language the app is speaking.
 *
 * These are the only addresses the app shows for sales and plans. They replaced the upstream
 * OpenBot page and the CopilotKit sales calendar, so no link a person follows from Turno leaves
 * for another product's site.
 */
const SITE = "https://turnoagents.com";

/** The sales form, in Brazilian Portuguese (the app's default language). */
export const BUSINESS_URL = `${SITE}/empresas.html#conversa`;

/** The plans page, in Brazilian Portuguese. */
export const PLANS_URL = `${SITE}/precos.html`;

export type BusinessLinks = {
  /** "Talk to sales": the form on our companies page. */
  sales: string;
  /** "See plans": our prices page. */
  plans: string;
};

/**
 * The two links for the language on screen. The English site lives under `/en`; anything that is
 * not English gets the Portuguese pages, which is what the rest of the app falls back to.
 *
 * `language` defaults to `i18n.language` so a caller outside a React render (or a component that
 * has already read the language) gets the current one without repeating the rule.
 */
export function businessLinks(language: string = i18n.language): BusinessLinks {
  if (language.toLowerCase().startsWith("en")) {
    return {
      sales: `${SITE}/en/empresas.html#conversa`,
      plans: `${SITE}/en/precos.html`,
    };
  }
  return { sales: BUSINESS_URL, plans: PLANS_URL };
}
