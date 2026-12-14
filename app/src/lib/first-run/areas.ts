import type { ColorId } from "@/components/agents/bot-face-art";
import i18n from "@/i18n";

/**
 * What somebody wants help with first, and the agent that comes out of it.
 *
 * Four areas, picked for what a person does on a Monday, not for what a model is. Each makes one
 * ready agent: a name, a colour, the instructions it runs on, and the first request already
 * written, which the person reads and sends from the conversation (it is never sent from here).
 * Words are read when asked for, so they follow the language on screen.
 */
export type AreaId = "mail" | "research" | "writing" | "sheets";

export type Area = {
  id: AreaId;
  color: ColorId;
  label: string;
  hint: string;
  agentName: string;
  agentPitch: string;
  instructions: string;
  draft: string;
};

export function areas(): Area[] {
  return [
    {
      id: "mail",
      color: "coral",
      label: i18n.t("Emails and messages"),
      hint: i18n.t("Reads, summarises and prepares replies"),
      agentName: i18n.t("Email assistant"),
      agentPitch: i18n.t(
        "It reads, summarises and prepares replies. Before it sends anything, it asks you.",
      ),
      instructions: i18n.t(
        "You help with emails and messages: read, summarise and draft replies in the person's own voice. Never send anything without asking first.",
      ),
      draft: i18n.t(
        "Summarise my emails from today in five lines and tell me which ones need a reply.",
      ),
    },
    {
      id: "research",
      color: "blue",
      label: i18n.t("Research and reading"),
      hint: i18n.t("Searches, reads and comes back with sources"),
      agentName: i18n.t("Research assistant"),
      agentPitch: i18n.t(
        "It searches, reads and comes back with the sources, so you can check what it says.",
      ),
      instructions: i18n.t(
        "You research and read for the person. Always cite the source of every claim, and say clearly when something could not be confirmed.",
      ),
      draft: i18n.t(
        "Research the three main competitors in my market and give me a short summary with the sources.",
      ),
    },
    {
      id: "writing",
      color: "violet",
      label: i18n.t("Writing and reports"),
      hint: i18n.t("Writes, reviews and adjusts the tone"),
      agentName: i18n.t("Writing assistant"),
      agentPitch: i18n.t(
        "It writes, reviews and adjusts the tone until the text sounds like you.",
      ),
      instructions: i18n.t(
        "You write and review texts and reports. Keep the person's voice, be direct, and say what you changed.",
      ),
      draft: i18n.t(
        "Write a short, friendly email introducing myself to a new client. Keep it to five lines.",
      ),
    },
    {
      id: "sheets",
      color: "teal",
      label: i18n.t("Spreadsheets and numbers"),
      hint: i18n.t("Organises data and explains the result"),
      agentName: i18n.t("Spreadsheet assistant"),
      agentPitch: i18n.t(
        "It organises the data and explains the result in plain words.",
      ),
      instructions: i18n.t(
        "You organise data and explain numbers in plain words. Show how you got each result, and flag anything that looks wrong.",
      ),
      draft: i18n.t(
        "I'll send you a spreadsheet. Tell me what stands out in the numbers and what I should check first.",
      ),
    },
  ];
}

/**
 * The labels a first-run agent is given as its title, in the catalogue's own English. The wizard
 * stores `title: area.label` when the agent is made, so the row keeps whichever language the
 * person saw that day; `localizeAgent` reads these back into the language on screen (#545).
 */
export const AREA_LABEL_KEYS = [
  "Emails and messages",
  "Research and reading",
  "Writing and reports",
  "Spreadsheets and numbers",
] as const;

/** The steps, by the number the server keeps for each (see `STEP_NUMBER` in the route). */
export const FIRST_RUN_STEPS = [
  "welcome",
  "mode",
  "ai",
  "agent",
  "ready",
  "area",
  "goals",
  "turno",
  "team",
  "data",
  "models",
  "tasks",
  "apps",
  "alerts",
  "done",
  "about",
] as const;
export type FirstRunStep = (typeof FIRST_RUN_STEPS)[number];

/**
 * A number per step, never a position. 1 to 9 and 16 are retired first-run/guided steps kept
 * reserved so anybody who stopped on one lands straight in Turno's conversation. 10 to 15 and 17
 * are the active tour (#809, #505). Numbers are never reused.
 */
export const STEP_NUMBER: Record<FirstRunStep, number> = {
  welcome: 1,
  mode: 2,
  ai: 4,
  agent: 5,
  ready: 6,
  area: 7,
  goals: 8,
  turno: 9,
  team: 10,
  data: 11,
  models: 12,
  tasks: 13,
  apps: 14,
  alerts: 15,
  done: 16,
  about: 17,
};

/**
 * The tour that opens first run (#809, #505): six screens plus the optional "About you" final step,
 * after sign-in and directly into Turno's conversation.
 */
export const TOUR_STEPS = [
  "team",
  "data",
  "models",
  "tasks",
  "apps",
  "alerts",
  "about",
] as const satisfies readonly FirstRunStep[];
export type TourStep = (typeof TOUR_STEPS)[number];
export const isTourStep = (value: string): value is TourStep =>
  (TOUR_STEPS as readonly string[]).includes(value);
